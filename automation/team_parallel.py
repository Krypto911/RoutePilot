# The contents of this file are subject to the Common Public Attribution License Version
# 1.0 (the “License”); you may not use this file except in compliance with the License.
# You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The
# License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have
# been added to cover use of software over a computer network and provide for limited
# attribution for the Original Developer. In addition, Exhibit A has been modified to be
# consistent with Exhibit B.
# Software distributed under the License is distributed on an “AS IS” basis, WITHOUT
# WARRANTY OF ANY KIND, either express or implied. See the License for the specific
# language governing rights and limitations under the License.
# The Original Code is RoutePilot.
# The Initial Developer of the Original Code is Krypto911. All portions of the code
# written by Krypto911 are Copyright (c) 2026 Krypto911. All Rights Reserved.
"""Bounded coding batches; the coordinator alone owns claims and integration.

Each coding lane reuses the existing guarded Runner in a private record directory.
No model calls or checks overlap the coding batch. A failure cancels every lane;
its inherited project lock is retained until all guards confirm cleanup.
"""
import copy
from concurrent.futures import ThreadPoolExecutor
import os
import time
import uuid

from runner import Halt, atomic_json, read_json, digest

MODULES = {'RP-03':'trips', 'RP-04':'location', 'RP-05':'facilities', 'RP-06':'hos',
           'RP-07':'assistant', 'RP-08':'voice', 'RP-09':'documents', 'RP-10':'settings'}
DEPENDENCIES = {'RP-03':['RP-02'], 'RP-04':['RP-02'], 'RP-05':['RP-03'],
                'RP-06':['RP-02'], 'RP-07':['RP-03','RP-06'], 'RP-08':['RP-07'],
                'RP-09':['RP-03'], 'RP-10':['RP-02'],
                'RP-11':[f'RP-{i:02d}' for i in range(3,11)], 'RP-12':['RP-11']}


class ParallelMixin:
    def ready_batch(self, queue):
        """Select distinct roles and disjoint files, in existing backlog order."""
        from team import overlaps
        selected = []
        for task in sorted(queue['tasks'], key=lambda t:self.state['board'][t['id']].get('priority',0)):
            row = self.state['board'][task['id']]
            if row['status'] != 'pending' or any(self.state['board'][d]['status'] != 'accepted' for d in row['dependencies']):
                continue
            if any(r['owner'] == row['owner'] or overlaps(r['files'],row['files']) for _,r in selected):
                continue
            selected.append((task,row))
            if len(selected) >= self.state.get('configured_concurrency',1):
                break
        return [t['id'] for t,_ in selected]

    def coding_batch(self, queue, entries, factory):
        from team import Team
        lanes = []
        # Create separate durable states before any process starts. Attempts are
        # consumed in the authoritative board before launch, never after success.
        for task, row, directory in entries:
            number = self.state['attempts'][row['id']] + 1
            if number > 2:
                raise Halt('retry_limit')
            self.state['attempts'][row['id']] = number
            row['attempt_deadline'] = min(row['deadline'], time.time()+2100)
            row['status'] = 'running'
            records = directory/'execution'
            lane = type(self)(records, resource_probe=self.probe)
            lane.write_human = False
            lane.state = copy.deepcopy(self.state)
            lane.state.update(active_task=row['id'], active_role=None, child_pid=None, active_executions=[])
            lane.lock_fd = self.lock_fd
            lane.monotonic_deadline = self.monotonic_deadline
            for name in ('queue.json','authorization.json'):
                if self.path(name).exists():
                    atomic_json(lane.path(name), read_json(self.path(name)))
            lane.checkpoint('lane_prepared')
            lanes.append((task,row,directory,lane,self.state['tokens']))
        self.state.update(active_task=None, active_role=None, phase='parallel_coding')
        self.checkpoint('coding_batch_started')
        initial_failures = copy.deepcopy(self.state['failures'])
        error = None
        results = {}
        # The parent polls immutable atomic snapshots, never a mutable lane state.
        def collect():
            active = []
            token_delta = 0
            failures = dict(initial_failures)
            lane_metrics = {}
            for task,row,directory,lane,start_tokens in lanes:
                snapshot = read_json(lane.path('state.json'))
                key = row['id']
                self.state['task_elapsed'][key] = snapshot['task_elapsed'][key]
                token_delta += snapshot['tokens']-start_tokens
                for signature, count in snapshot['failures'].items():
                    failures[signature] = failures.get(signature,0) + count-initial_failures.get(signature,0)
                lane_metrics[key] = snapshot.get('resource_latest', {})
                if snapshot.get('child_pid'):
                    active.append({'task':key, 'role':row['owner'], 'phase':'coding',
                                   'pid':snapshot['child_pid'], 'updated_at':snapshot['updated_at'],
                                   'last_event':snapshot.get('last_agent_event')})
                row['worker_progress'] = {'updated_at':snapshot['updated_at'],
                    'last_event':snapshot.get('last_agent_event'),
                    'process_evidence':snapshot.get('process_evidence'),
                    'blocker':snapshot.get('reported_blocker')}
            self.state['tokens'] = lanes[0][4] + token_delta
            self.state['active_executions'] = active
            self.state['failures'] = failures
            self.state['lane_resources'] = lane_metrics
            rss = sum(m.get('group_rss_mib',0) for m in lane_metrics.values())
            self.state['parallel_peak_rss_mib'] = max(self.state.get('parallel_peak_rss_mib',0),rss)
        def execute(lane, task, row, directory):
            try:
                return lane.model_call(queue,task,lane.state['board'][row['id']],row['owner'],'coding',directory,factory)
            except Halt as exc:
                if exc.reason not in getattr(self, 'coding_local_failures', ('task_timeout','attempt_timeout','task_sandbox_denied')):
                    raise
                lane.state['board'][row['id']]['blocker']=exc.reason
                lane.checkpoint('task_operation_denied' if exc.reason=='task_sandbox_denied' else 'task_budget_exhausted')
                return False, {'decision':'reject','blocker':{'category':'sandbox' if exc.reason=='task_sandbox_denied' else 'task_budget'}}
        with ThreadPoolExecutor(max_workers=len(lanes)) as pool:
            futures = [(pool.submit(execute,lane,task,row,directory), lane, row['id']) for task,row,directory,lane,_ in lanes]
            try:
                while not all(f.done() for f,_,_ in futures):
                    collect()
                    self.guards(queue)
                    for f,_,_ in futures:
                        if f.done() and f.exception() is not None:
                            raise f.exception()
                    time.sleep(.1)
                for future,lane,key in futures:
                    results[key] = future.result()
            except BaseException as exc:
                error = exc
                for _,lane,_ in futures:
                    lane.stop_signal = True
                # Context manager joins only after guarded cleanup; never orphan.
            finally:
                for future,_,_ in futures:
                    try:
                        future.result()
                    except BaseException as exc:
                        if error is None:
                            error = exc
                collect()
        for task,row,directory,lane,_ in lanes:
            snapshot = read_json(lane.path('state.json'))
            self.state['board'][row['id']] = snapshot['board'][row['id']]
            self.state['board'][row['id']]['worker_progress'] = row.get('worker_progress')
            if snapshot.get('process_evidence',{}).get('cleanup_confirmed') is not True:
                error = error or Halt('cleanup_unconfirmed')
        self.state.update(active_executions=[], child_pid=None)
        self.checkpoint('coding_batch_finished')
        if error:
            raise error
        return results

    def finish_submission(self, queue, task, row, directory, result, factory=None, check_factory=None):
        try:
            return self._finish_submission(queue, task, row, directory, result, factory, check_factory)
        except Halt as error:
            # Only task-local validation/budget/rejection failures are contained.
            # Integrity, auth, usage, sandbox, resource and process failures propagate.
            if error.reason not in ('invalid_result', 'task_timeout', 'attempt_timeout', 'acceptance_failed', 'repeated_failure', 'task_sandbox_denied'):
                raise
            if error.reason == 'invalid_result' and (self.state.get('phase') not in ('peer_review', 'integration_review') or not (self.state.get('process_evidence') or {}).get('cleanup_confirmed')):
                raise
            row.update(status='blocked', blocker=error.reason, previous_workspace=row['workspace'])
            self.state.update(active_task=None, active_role=None)
            self.checkpoint('task_blocked_independent_work_continues')

    def _finish_submission(self, queue, task, row, directory, result, factory=None, check_factory=None):
        key=task['id']
        self.state['active_task']=key
        self.inspect_diff(row,directory)
        ok,report=result
        ok=ok and report['decision']=='ready'
        if ok:
            ok=self.check_candidate(queue,task,row,directory,directory/'candidate','candidate_checks',check_factory)
        if ok:
            reviewer='quality' if row['owner']!='quality' else 'interface'
            row['reviewer']=reviewer
            ok,review=self.model_call(queue,task,row,reviewer,'peer_review',directory,factory)
            ok=ok and review['decision']=='approve'
            row['review_outcome']='approved' if ok else 'rejected'
        if ok and row['owner']!='coordinator':
            ok,review=self.model_call(queue,task,row,'coordinator','integration_review',directory,factory)
            ok=ok and review['decision']=='approve'
        if ok:
            self.integrate(queue,task,row,directory,check_factory)
        else:
            row.update(review_outcome='rejected',previous_workspace=row['workspace'])
            if report.get('blocker',{}).get('category') in ('ownership','task_budget','sandbox') or self.state['attempts'][key]>=2:
                row.update(status='blocked',blocker=row.get('blocker') or ('ownership' if report.get('blocker',{}).get('category')=='ownership' else 'retry_limit'))
                self.checkpoint('task_blocked_independent_work_continues')
            else:
                row['status']='pending'
                self.checkpoint('corrective_attempt_pending')

    def run_parallel(self, factory=None, check_factory=None):
        from team import inventory, validate_queue
        with self.lock():
            self.state = read_json(self.path('state.json'))
            if self.state['status'] != 'prepared':
                raise Halt('existing_team_review_required')
            if factory is None and read_json(self.path('launch.json')).get('pid') != os.getpid():
                raise Halt('manual_launcher_required')
            queue = self.validate_task_queue(read_json(self.path('queue.json')))
            self.monotonic_deadline = time.monotonic()+max(0,self.state['deadline']-time.time())
            self.state.update(status='running', supervisor_pid=os.getpid(), supervisor_started_at=time.time(), active_executions=[])
            self.expected_main = self.source_inventory(__import__('team').ROOT)
            self.checkpoint('parallel_team_started')
            try:
                if factory is None:
                    self.authorize(queue)
                self.guards(queue,preflight=True)
                for task in queue['tasks']:
                    row=self.state['board'][task['id']]
                    if row['status']=='submitted':
                        from team import ROOT
                        self.finish_submission(queue,task,row,ROOT/row['workspace'],(True,row['submitted_report']),factory,check_factory)
                while len(self.state['completed']) < len(queue['tasks']):
                    keys = self.ready_batch(queue)
                    if not keys:
                        self.state.update(active_task=None,active_role=None,phase='blocked_tasks')
                        return self.block('task_specific_blockers')
                    entries=[]
                    for key in keys:
                        task=next(t for t in queue['tasks'] if t['id']==key)
                        row=self.claim(key)
                        directory=self.assignment(row,self.state['attempts'][key]+1)
                        if factory is None and not self.check_candidate(queue,task,row,directory,directory/'candidate','sandbox_probe',check_factory):
                            raise Halt('sandbox')
                        try:
                            ok,report=self.model_call(queue,task,row,'coordinator','intake',directory,factory)
                        except Halt as error:
                            if error.reason != 'task_sandbox_denied':
                                raise
                            row.update(status='blocked',blocker=error.reason)
                            self.state.update(active_task=None,active_role=None)
                            self.checkpoint('task_blocked_independent_work_continues')
                            continue
                        if not ok or report['decision']!='ready':
                            raise Halt('coordinator_intake_blocked')
                        entries.append((task,row,directory))
                    if not entries:
                        continue
                    # claim reloads state from disk, so use current row references.
                    entries=[(t,self.state['board'][r['id']],d) for t,r,d in entries]
                    results=self.coding_batch(queue,entries,factory)
                    for task, old_row, directory in entries:
                        ok, report = results[task['id']]
                        if ok and report.get('decision') == 'ready':
                            self.state['board'][task['id']].update(status='submitted', submitted_report=report)
                    self.checkpoint('batch_submissions_preserved')
                    for task,old_row,directory in entries:
                        self.finish_submission(queue,task,self.state['board'][task['id']],directory,results[task['id']],factory,check_factory)
                self.state.update(status='complete',active_task=None,active_role=None,phase='complete')
                self.checkpoint('team_complete')
                return 0
            except Halt as error:
                for row in self.state['board'].values():
                    if row['id'] == self.state.get('active_task') and row['status'] in ('assigned','running','review'):
                        row.update(status='blocked',blocker=error.reason)
                return self.block(error.reason)
            except (OSError,ValueError,TypeError,KeyError) as error:
                self.state['runner_exception']=type(error).__name__
                return self.block('team_error')

    def finish_resize_transition(self, transaction):
        import team
        record=read_json(transaction)
        archive=team.ROOT/record['archive']
        if not archive.resolve().is_relative_to(self.directory) or record['state']['session_id']!=team.SESSION or record['state']['deadline']!=team.DEADLINE:
            raise Halt('invalid_resize_transaction')
        if self.path('STOP').exists() and team.sha(self.path('STOP'))!=record['stop_sha256']:
            raise Halt('new_stop_requires_review')
        if any((p/'STOP').exists() for p in (team.SOURCE,team.ROOT/'.automation')):
            raise Halt('other_stop_requires_review')
        if record['state']['instructions_digest']!=self.instruction_digest():
            raise Halt('resize_controls_changed')
        if time.time()>=record['state']['deadline']:
            raise Halt('session_timeout')
        atomic_json(self.path('queue.json'),record['queue'])
        atomic_json(self.path('authorization.json'),record['authorization'])
        self.state=record['state']
        for name in ('STOP','launch.json'):
            if self.path(name).exists():
                self.path(name).rename(archive/('rearmed-'+name))
        self.checkpoint('resize_resume_prepared')
        self.project_progress()
        transaction.rename(archive/'completed-transition.json')
        return {'status':'prepared_not_running','configured_concurrency':2,'deadline':self.state['deadline'],
                'deadline_utc':team.utc(self.state['deadline']),
                'remaining_seconds':int(self.state['deadline']-time.time()),'recovery_archive':str(archive)}

    def resume_resize(self):
        """Explicitly authorized transition, after lock-based recovery inspection.

        Archive the exact latch and receipts instead of deleting them. This
        command never forks, resets attempts, or extends any session budget.
        """
        import team
        self.recover()
        with self.lock():
            transaction=self.path('resize-transition.json')
            if transaction.exists():
                return self.finish_resize_transition(transaction)
            self.state=read_json(self.path('state.json'))
            if self.state['session_id']!=team.SESSION or self.state['deadline']!=team.DEADLINE:
                raise Halt('unexpected_session')
            if time.time()>=self.state['deadline']:
                raise Halt('session_timeout')
            if self.state['status'] not in ('prepared','blocked_limit') or self.state.get('reason') not in (None,'stopped'):
                raise Halt('resize_stop_only')
            if any((p/'STOP').exists() for p in (team.SOURCE,team.ROOT/'.automation')):
                raise Halt('other_stop_requires_review')
            recovery=read_json(team.ROOT/self.state['recovery_record'])
            if any(r.get('integration_stage') not in (None,'verified') or not r['within_ownership'] for r in recovery['workspaces']):
                raise Halt('partial_work_requires_review')
            if recovery['workspaces']:
                raise Halt('existing_assignments_require_review')
            if not self.path('STOP').exists():
                raise Halt('resize_stop_receipt_required')
            ram,swap,disk=self.probe()
            if ram<2048 or disk<1024 or os.cpu_count()<2:
                raise Halt('resources')
            archive=self.path('resize-recovery-'+uuid.uuid4().hex)
            archive.mkdir()
            for name in ('state.json','queue.json','authorization.json','launch.json','STOP'):
                if self.path(name).exists():
                    import shutil
                    shutil.copy2(self.path(name),archive/name)
            queue=read_json(self.path('queue.json'))
            for task in queue['tasks']:
                key=task['id'];row=self.state['board'][key]
                if key in DEPENDENCIES:
                    task['depends_on']=DEPENDENCIES[key]
                    row['dependencies']=DEPENDENCIES[key]
                if key=='RP-11': row['files']=['app/**','tests/**','MORNING_REPORT.md']
                if key in MODULES:
                    row['files']=['app/'+MODULES[key]+'.mjs','tests/'+key.lower().replace('-', '')+'.test.mjs']
                    if key=='RP-09': row['files'].append('app/samples/**')
                task['prompt'] += (' Current modular contract overrides historical shared-file instructions: edit only assigned files; '
                    'read automation/MODULE_OWNERSHIP.md; do not edit plans or shared core/app shell. '
                    'Use node automation/acceptance.mjs '+key+' --task-only. Report progress and exact blockers.')
            auth=read_json(self.path('authorization.json'))
            auth.update(max_concurrency=2,resize_authorization='User explicitly authorized resumption after deliberate resize stop; 8 GB RAM, no extra charges; preserve deadline and budgets.',
                        scaling='Remain at two total model calls until measured concurrent service headroom is reviewed.')
            self.state.update(status='prepared',reason=None,phase='prepared',active_task=None,active_role=None,child_pid=None,
                supervisor_pid=None,active_executions=[],configured_concurrency=2,
                queue_digest=digest(queue),authorization_digest=digest(auth),instructions_digest=self.instruction_digest(),
                resize_recovery={'archive':str(archive.relative_to(team.ROOT)),'time':time.time(),
                    'available_mib':ram,'swap_mib':swap,'cpu_count':os.cpu_count(),'manual_launch_required':True})
            atomic_json(transaction,{'archive':str(archive.relative_to(team.ROOT)),
                'queue':queue,'authorization':auth,'state':self.state,'stop_sha256':team.sha(self.path('STOP'))})
            return self.finish_resize_transition(transaction)
