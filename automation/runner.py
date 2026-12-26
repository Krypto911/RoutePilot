#!/usr/bin/env python3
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
"""Finite RoutePilot supervisor. Linux, Python standard library only."""
import argparse
from contextlib import contextmanager
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import re
import selectors
import shlex
import shutil
import signal
import subprocess
import sys
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
MAX_LOG = 5 * 1024 * 1024
MAX_LINE = 256 * 1024
POLL = 0.1


class Halt(Exception):
    def __init__(self, reason):
        self.reason = reason
        super().__init__(reason)


def local(path):
    path = Path(path).absolute()
    if not path.resolve().is_relative_to(ROOT):
        raise Halt("outside_project")
    # Reject symlinks, including a link pointing back into the project.
    for part in (path, *path.parents):
        if part == ROOT:
            break
        if part.is_symlink():
            raise Halt("symlink_path")
    return path


def read_json(path):
    path = local(path)
    if path.stat().st_size > MAX_LINE:
        raise Halt("oversized_metadata")
    return json.loads(path.read_text())


def atomic_json(path, value):
    path = local(path)
    temporary = local(path.with_name(path.name + ".tmp"))
    with temporary.open("w", encoding="utf-8") as stream:
        json.dump(value, stream, indent=2, sort_keys=True)
        stream.write("\n")
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary, path)


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def validate_queue(queue):
    if queue.get("version") != 1:
        raise Halt("invalid_queue_version")
    tasks = queue.get("tasks", [])
    if not 1 <= len(tasks) <= 12:
        raise Halt("queue_size")
    seen = set()
    for task in tasks:
        key = task.get("id", "")
        if not re.fullmatch(r"RP-(?:0[1-9]|1[0-2])", key) or key in seen:
            raise Halt("task_id")
        if not set(task.get("depends_on", [])).issubset(seen):
            raise Halt("queue_order")
        checks = task.get("acceptance", [])
        if (not checks or len(checks) != len(set(checks)) or
                not all(re.fullmatch(r"[a-z_]{1,80}", c) for c in checks)):
            raise Halt("acceptance_missing")
        if not isinstance(task.get("prompt"), str) or len(task["prompt"]) > 10000:
            raise Halt("invalid_prompt")
        if "budget_seconds" in task and (type(task["budget_seconds"]) not in (int, float)
                or not math.isfinite(task["budget_seconds"]) or not 0 < task["budget_seconds"] <= 3600):
            raise Halt("invalid_task_budget")
        seen.add(key)
    for name, maximum in (("session_seconds", 28800), ("task_seconds", 3600),
                          ("attempt_seconds", 2100)):
        value = queue.get("limits", {}).get(name)
        if type(value) not in (int, float) or not math.isfinite(value) or not 0 < value <= maximum:
            raise Halt("invalid_limit")
    token_limit = queue["limits"].get("token_limit")
    if token_limit is not None and (type(token_limit) is not int or token_limit <= 0):
        raise Halt("invalid_limit")
    anchor = queue.get("session_started_at")
    if anchor is not None and (type(anchor) not in (int, float) or not math.isfinite(anchor)
                               or anchor > time.time() + 1):
        raise Halt("invalid_session_anchor")
    return queue


def resources():
    values = {}
    for line in Path("/proc/meminfo").read_text().splitlines():
        key, value = line.split(":", 1)
        values[key] = int(value.split()[0]) / 1024
    return (values["MemAvailable"], values["SwapTotal"] - values["SwapFree"],
            shutil.disk_usage(ROOT).free / (1024 * 1024))


def classify(text):
    """Error vocabulary for trusted error fields only; never scan entire events."""
    text = text.lower()
    patterns = (
        ("authentication", r"unauthorized|authentication.*(?:fail|error|required)|invalid.api.key|not.logged.in|401\b"),
        ("usage_limit", r"rate.limit|usage.limit|quota.*(?:exceed|exhaust)|insufficient.credit|429\b"),
        ("sandbox", r"sandbox.*(?:fail|error|denied)|network.namespace|operation.not.permitted|read.only.file.system|permission.denied"),
        ("approval_required", r"approval.required|requires?.approval|approval.request|require_escalated|needs?.permission"),
        ("resources", r"out.of.memory|cannot.allocate.memory|oom.kill"),
    )
    for reason, pattern in patterns:
        if re.search(pattern, text):
            return reason
    return None


# These are protocol/control signals, never a search across serialized events.
APPROVAL_EVENTS = {"approval.required", "approval.requested", "approval_required",
                   "exec_approval_request", "apply_patch_approval_request",
                   "item.command_execution.request_approval", "item.file_change.request_approval"}
ERROR_CODES = {
    "authentication": "authentication", "usage_limit": "usage_limit",
    "sandbox": "sandbox", "resources": "resources",
    "approval_required": "approval_required", "approval_denied": "approval_required",
    "permission_denied": "sandbox", "sandbox_denied": "sandbox", "sandbox_error": "sandbox",
    "authentication_required": "authentication", "authentication_failed": "authentication",
    "unauthorized": "authentication", "usage_limit_exceeded": "usage_limit",
    "rate_limit_exceeded": "usage_limit", "quota_exceeded": "usage_limit",
    "out_of_memory": "resources",
}
EVENT_TYPES = {"thread.started", "turn.started", "turn.completed", "turn.failed", "error",
               "item.started", "item.updated", "item.completed"} | APPROVAL_EVENTS
ITEM_TYPES = {"agent_message", "reasoning", "command_execution", "file_change",
              "mcp_tool_call", "web_search", "todo_list", "error", "approval_request"}


def error_reason(value):
    """Only call on a protocol error field, not commands, prompts or tool output."""
    if isinstance(value, dict):
        code = value.get('code')
        if isinstance(code, str) and code in ERROR_CODES:
            return ERROR_CODES[code]
        value = value.get('message', '')
    return classify(value) if isinstance(value, str) else None


def command_error_reason(item):
    """Failed tools: explicit diagnostic lines, never approval words in a file.

    Ordinary assertion failures/nonmatches remain correctable by the worker.
    Protocol denial fields are handled before this fallback.
    """
    if item.get('exit_code') in (137, -9):
        return 'resources'
    if item.get('exit_code') in (0, None):
        return None
    output = item.get('aggregated_output', '')
    if not isinstance(output, str):
        return 'invalid_agent_output'
    for line in output.splitlines():
        # Actual shell/tool exceptions carry an error prefix. Printed prose
        # merely mentioning approvals is still not an approval channel.
        if re.match(r'(?i)^\s*(?:(?:/[^\s:]*/)?(?:bash|sh|mkdir|cp|mv|rm|touch|cat|sed|rg|python3?|node|git|find|ls|chmod|chown|ln|tee):|PermissionError:)', line):
            if re.search(r'(?i)permission denied|operation not permitted|read.only.file.system|errno\s+(?:1|13|30)\b', line):
                return 'sandbox'
        if re.match(r'(?i)^\s*(?:(?:error|fatal|bwrap|sandbox-exec)[: ]+)?(?:authentication (?:failed|required)|unauthorized\b|usage limit|rate limit|quota (?:exceeded|exhausted)|sandbox.*(?:failed|error|denied)|failed to.*(?:sandbox|namespace)|operation not permitted|permission denied|read.only.file.system|out of memory|cannot allocate memory)', line):
            reason = classify(line)
            if reason and reason != 'approval_required':
                return reason
    return None


def event_signal(event):
    """Return (category, field) using the event's semantics and relevant fields."""
    kind = event.get('type')
    if kind in APPROVAL_EVENTS:
        return 'approval_required', 'type'
    if kind in ('error', 'turn.failed'):
        field = 'error' if 'error' in event else 'message'
        return error_reason(event.get(field)) or 'agent_error', field
    item = event.get('item')
    if not kind.startswith('item.') or not isinstance(item, dict):
        return None, None
    item_type = item.get('type')
    if item_type == 'approval_request':
        return 'approval_required', 'item.type'
    if item_type in ('command_execution', 'file_change'):
        if item.get('status') in ('approval_required', 'approval_denied', 'denied', 'declined'):
            return 'approval_required', 'item.status'
        if item.get('error'):
            return error_reason(item['error']) or 'agent_error', 'item.error'
        if item.get('status') == 'failed' and item_type == 'file_change':
            return 'agent_error', 'item.status'
    if item_type == 'error':
        return error_reason(item.get('message')) or 'agent_error', 'item.message'
    # aggregated_output is arbitrary program output, even when exit_code != 0.
    # It can be a printed document/test fixture. It is not an approval channel.
    if kind == 'item.completed' and item_type == 'agent_message':
        message = item.get('text', '')
        if isinstance(message, str):
            try:
                final = json.loads(message)
            except ValueError:
                # An exact documented control signal; prose mentioning approvals
                # (including prose prefixed BLOCKED:) does not qualify.
                match = re.fullmatch(r'BLOCKED: (approval_required|authentication|usage_limit|sandbox|resources)', message.strip())
                return (match[1], 'item.text.control') if match else (None, None)
            if isinstance(final, dict) and final.get('outcome') == 'approval_required':
                return 'approval_required', 'item.text.outcome'
    return None, None


def diagnostic_context(text):
    """Bounded structural metadata; never save command arguments or free text."""
    try:
        event = json.loads(text)
    except ValueError:
        return {'event_type': 'unstructured'}
    if not isinstance(event, dict) or not isinstance(event.get('type'), str):
        return {'event_type': 'invalid'}
    kind = event['type']
    context = {'event_type': kind if kind in EVENT_TYPES else 'unknown'}
    _, field = event_signal(event)
    if field:
        context['signal_field'] = field
    error = event.get('error')
    if isinstance(error, dict) and isinstance(error.get('code'), str) and error['code'] in ERROR_CODES:
        context['error_code'] = error['code']
    item = event.get('item', {})
    if not isinstance(item, dict):
        return context
    item_type = item.get('type')
    context['item_type'] = item_type if isinstance(item_type, str) and item_type in ITEM_TYPES else 'unknown'
    status = item.get('status')
    if status in ('in_progress', 'completed', 'failed', 'denied', 'declined', 'approval_required', 'approval_denied'):
        context['operation_status'] = status
    code = item.get('exit_code')
    if type(code) is int and -255 <= code <= 255:
        context['operation_exit_code'] = code
    error = item.get('error')
    if isinstance(error, dict) and isinstance(error.get('code'), str) and error['code'] in ERROR_CODES:
        context['error_code'] = error['code']
    if item_type == 'command_execution':
        if not field:
            context['signal_field'] = 'item.exit_code_or_status'
        context['output_role'] = 'untrusted_program_output'
        context['operation'] = 'shell_command'
        command = item.get('command')
        if isinstance(command, str):
            context['command_sha256'] = hashlib.sha256(command.encode()).hexdigest()
            try:
                parts = shlex.split(command)
            except ValueError:
                parts = []
            safe_executables = {'bash', 'sh', 'python3', 'python', 'node', 'cat', 'rg',
                                'sed', 'ls', 'git', 'npm', 'curl', 'wget', 'mkdir', 'cp'}
            executable = Path(parts[0]).name if parts else ''
            context['executable'] = executable if executable in safe_executables else 'redacted'
    elif item_type == 'file_change':
        context['operation'] = 'file_change'
    elif kind in APPROVAL_EVENTS:
        context['operation'] = 'approval_request'
    else:
        context['operation'] = 'agent_report' if item_type == 'agent_message' else 'protocol_error'
    return context


def diagnostic_payload(text):
    """Select diagnostic prose; do not redact an entire command or document."""
    try:
        event = json.loads(text)
    except ValueError:
        return 'invalid JSON output'
    if not isinstance(event, dict):
        return 'invalid JSON output'
    if event.get('type') in ('error', 'turn.failed'):
        value = event.get('error', event.get('message', ''))
    else:
        item = event.get('item', {})
        if not isinstance(item, dict):
            return 'invalid JSON output'
        if item.get('type') == 'agent_message':
            # Structured outcome is recorded by signal_field and classification.
            # Do not persist arbitrary final content or quoted document text.
            return 'agent report'
        value = item.get('error', item.get('message', ''))
    if isinstance(value, dict):
        value = value.get('message', '')
    return value if isinstance(value, str) else ''


def diagnostic_text(text):
    """Fail-closed redaction: retain diagnostic vocabulary, never arbitrary payloads.

    Paths, identifiers, credentials, coordinates and free prose are all omitted.
    This intentionally sacrifices verbatim messages for synthetic-only logs.
    """
    words = set("warning warn error fatal info debug trace failed failure authentication unauthorized usage limit exceeded quota sandbox network namespace operation not permitted permission denied approval required requires resources out of memory cannot allocate invalid output json process exit code retry timeout connection disconnected unexpected internal panic panicked traceback token expired unavailable read only file system initialize initializing telemetry exporter disabled skipping deprecated".split())
    # Remove complete common secret-bearing values before vocabulary filtering.
    # Structural context is retained separately using fixed enumerations.
    text = re.sub(r'(?i)\b(?:bearer\s+\S+|(?:api[_-]?key|token|password|secret|authorization)\s*[:=]\s*(?:"[^"\n]*"|\'[^\'\n]*\'|\S+))', '[redacted]', text[:4096])
    tokens = re.findall(r"[A-Za-z]+|[^A-Za-z\s]+", text)
    safe = []
    for token in tokens:
        value = token.lower() if token.lower() in words else '[redacted]'
        if value != '[redacted]' or not safe or safe[-1] != value:
            safe.append(value)
    return ' '.join(safe)[:512]


def stderr_context(text):
    """Only fixed diagnostic categories/codes, never raw identifiers or payloads.

    These hints explain retained diagnostics; they do not prove recovery or
    authorize retries. Process exit and structured protocol remain authoritative.
    """
    clean = re.sub(r'(?i)\b(?:bearer\s+\S+|(?:api[_-]?key|token|password|secret|authorization)\s*[:=]\s*(?:"[^"\n]*"|\'[^\'\n]*\'|\S+))', '', text[:4096])
    context = {}
    level = re.search(r'(?i)(?:^|\s)(TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL|PANIC)(?=\s|:|$)', clean)
    if level:
        context['severity'] = level[1].lower()
    # Exact known module prefixes map to fixed categories; never save suffixes.
    for prefix, category in (('codex_core::', 'core'), ('codex_api::', 'transport'),
                             ('codex_exec::', 'execution'), ('codex_otel::', 'telemetry'),
                             ('opentelemetry', 'telemetry')):
        if re.search(r'(?<![\w/])' + re.escape(prefix), clean):
            context['module_category'] = category
            break
    known_codes = set(ERROR_CODES) | {'invalid_request_error', 'invalid_request',
        'invalid_argument', 'invalid_response', 'server_error', 'internal_error',
        'connection_reset', 'connection_closed', 'stream_disconnected', 'timeout'}
    codes = re.findall(r'(?i)\b(?:error[ _]code|code)["\']?\s*[:=]\s*["\']?([a-z_]+)\b', clean)
    safe_codes = sorted({code.lower() for code in codes if code.lower() in known_codes})
    if safe_codes:
        context['error_codes'] = safe_codes
    errno = re.findall(r'(?i)\b(?:errno|os error)\s*[:=]?\s*(\d{1,3})\b', clean)
    safe_errno = sorted({int(code) for code in errno if int(code) in {1, 2, 5, 12, 13, 28, 30, 32, 104, 110, 111}})
    if safe_errno:
        context['errno'] = safe_errno
    statuses = re.findall(r'(?i)\b(?:http(?:/\d(?:\.\d)?)?(?: status)?|status(?: code)?)\s*[:=]?\s*(\d{3})\b', clean)
    safe_statuses = sorted({int(code) for code in statuses if int(code) in {400, 401, 403, 404, 408, 409, 413, 422, 429, 500, 502, 503, 504}})
    if safe_statuses:
        context['http_status'] = safe_statuses
    hints = [hint for hint in ('retry', 'retrying', 'reconnect', 'reconnecting', 'timeout', 'disconnected')
             if re.search(r'(?i)\b' + hint + r'\b', clean)]
    if hints:
        context['transport_hints'] = hints
    return context


def stderr_failure(text):
    # A generic ERROR log can accompany a successful protocol completion. Keep
    # its diagnostic evidence, but let explicit control signals/exit determine
    # terminality. Never infer a retry from a diagnostic hint.
    try:
        event = json.loads(text)
    except ValueError:
        event = None
    if isinstance(event, dict) and isinstance(event.get('type'), str):
        reason, _ = event_signal(event)
        if reason:
            return reason
    context = stderr_context(text)
    for code in context.get('error_codes', []):
        if code in ERROR_CODES:
            return ERROR_CODES[code]
    if set(context.get('errno', [])) & {1, 13, 30}:
        return 'sandbox'
    if 12 in context.get('errno', []):
        return 'resources'
    reason = classify(text)
    if reason == 'approval_required' and not re.match(
            r'(?i)^\s*(?:(?:error|fatal|warn|warning)[: ]+)?(?:approval[ _]required|approval[ _]request|requires? approval|needs? permission)\b', text):
        reason = None
    return reason or ('stderr_error' if re.search(
        r'(?im)(?:^|\s)(?:fatal|panic|panicked)(?:\s|:|\[|$)|^Traceback \(most recent call last\)', text) else None)


def codex_command():
    # Confirmed against installed codex-cli 0.158.0 help. No shell interpolation.
    args = ["codex", "--no-daemon", "--ask-for-approval", "never", "exec",
            "--ignore-user-config", "--ephemeral", "--sandbox", "workspace-write",
            "--cd", str(ROOT), "--json", "--color", "never",
            "--output-schema", str(ROOT / "automation/result.schema.json")]
    overrides = ['approval_policy="never"', "sandbox_workspace_write.network_access=false",
                 "sandbox_workspace_write.writable_roots=[]",
                 "sandbox_workspace_write.exclude_slash_tmp=true",
                 "sandbox_workspace_write.exclude_tmpdir_env_var=true",
                 "features.multi_agent=false", "features.hooks=false",
                 "features.plugins=false", "features.apps=false",
                 "features.goals=false", "web_search=\"disabled\"",
                 'forced_login_method="chatgpt"']
    for value in overrides:
        args.extend(["-c", value])
    return args + ["-"]


class Runner:
    def __init__(self, directory=None, resource_probe=resources):
        self.directory = local(directory or ROOT / ".automation")
        self.directory.mkdir(parents=True, exist_ok=True)
        self.probe = resource_probe
        self.state = None
        self.lock_fd = None
        self.stop_signal = False
        self.last_heartbeat = 0
        self.lock_path = (self.directory / 'runner.lock' if self.directory.is_relative_to(ROOT / '.automation/tests')
                          else ROOT / '.automation/runner.lock')

    def path(self, name):
        return local(self.directory / name)

    @contextmanager
    def lock(self):
        # Global project lock covers live, probe, and test runners alike.
        with local(self.lock_path).open("a+") as stream:
            try:
                fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise Halt("already_active_or_orphan_child") from None
            self.lock_fd = stream.fileno()
            try:
                yield
            finally:
                self.lock_fd = None
                # Do not explicitly unlock: an inherited child FD must retain
                # the lock if the runner dies before cleanup.

    def checkpoint(self, event):
        self.state["updated_at"] = time.time()
        self.last_heartbeat = time.monotonic()
        atomic_json(self.path("state.json"), self.state)
        record = {"time": self.state["updated_at"], "event": event,
                  "status": self.state["status"], "task": self.state.get("active_task"),
                  "attempts": self.state["attempts"], "tokens": self.state["tokens"],
                  "reason": self.state.get("reason"), "exit_code": self.state.get("exit_code"),
                  "process_evidence": self.state.get("process_evidence"),
                  "last_diagnostic": self.state.get("last_diagnostic")}
        line = json.dumps(record) + "\n"
        log = self.path("progress.jsonl")
        size = log.stat().st_size if log.exists() else 0
        if size + len(line.encode()) > MAX_LOG - 8192:
            raise Halt("log_limit")
        with log.open("a", encoding="utf-8") as stream:
            stream.write(line)
        self.report()
        if self.directory == ROOT / ".automation":
            # Human progress is generated from evidence, never model prose.
            self.write_progress()

    def diagnostic(self, source, text, reason=None):
        record = {'session_id': self.state['session_id'], 'task': self.state['active_task'],
                  'attempt': self.state['attempts'][self.state['active_task']],
                  'phase': self.state.get('phase', 'coding'), 'time': time.time(),
                  'source': source, 'classification': reason or 'diagnostic',
                  'message': diagnostic_text(diagnostic_payload(text) if source == 'structured_stdout' else text)}
        if source == 'structured_stdout':
            record.update(diagnostic_context(text))
        elif source == 'stderr':
            record.update(stderr_context(text))
        self.state['last_diagnostic'] = record
        count = self.state.get('diagnostic_count', 0)
        self.state['diagnostic_count'] = count + 1
        if count >= 64 and reason is None:
            self.state['diagnostics_omitted'] = self.state.get('diagnostics_omitted', 0) + 1
            return
        path = self.path('diagnostics.jsonl')
        line = json.dumps(record) + '\n'
        if path.exists() and path.stat().st_size + len(line) > MAX_LOG:
            raise Halt('log_limit')
        with path.open('a') as stream:
            stream.write(line)

    def write_progress(self):
        state = self.state
        utc = time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime(state["updated_at"]))
        lines = ["# RoutePilot overnight progress", "", f"Updated: {utc}",
                 f"Status: {state['status']}; task: {state.get('active_task') or 'none'}",
                 f"Completed with independent checks: {', '.join(state['completed']) or 'none'}",
                 f"Blocker: {state.get('reason') or 'none'}", "",
                 "Independent verification:"]
        for key, result in state.get("verification", {}).items():
            lines.append(f"- {key}: {result}")
        pending = [key for key in state['attempts'] if key not in state['completed']]
        lines += ["", f"Next/incomplete: {', '.join(pending) or 'none'}",
                  "Detailed behavior and manual-check gaps: TASKS.md and MORNING_REPORT.md."]
        local(ROOT / "PROGRESS.md").write_text("\n".join(lines) + "\n")

    def report(self):
        # Only allowlisted metadata; no captured agent text or private filenames.
        state = self.state
        lines = ["# Automation session", "", f"Status: {state['status']}",
                 f"Reason: {state.get('reason') or 'none'}",
                 f"Completed: {', '.join(state['completed']) or 'none'}",
                 f"Reported tokens: {state['tokens']}",
                 f"Remaining seconds: {max(0, int(state['deadline'] - time.time()))}",
                 "", "Review project diffs and targeted check evidence before any new run.",
                 f"Supervisor PID: {state.get('supervisor_pid')}",
                 f"Deadline UTC: {time.strftime('%Y-%m-%d %H:%M:%S UTC', time.gmtime(state['deadline']))}",
                 "No automatic resumption. Completion requires the fixed independent verifier."]
        self.path("report.md").write_text("\n".join(lines) + "\n")

    def block(self, reason):
        if reason == "interrupted":
            status = "interrupted"
        elif reason in ("approval_required", "authorization_missing", "usage_policy_missing"):
            status = "blocked_approval"
        elif reason in ("session_timeout", "task_timeout", "attempt_timeout", "usage_limit",
                        "resources", "log_limit", "output_limit", "stopped"):
            status = "blocked_limit"
        else:
            status = "blocked_failure"
        self.state.update(status=status, reason=reason)
        try:
            self.checkpoint("stopped")
        except Halt:
            atomic_json(self.path("state.json"), self.state)
            self.report()
        return 2

    def authorize(self, queue):
        auth = queue.get("authorization", {})
        if (auth.get("implementation") is not True or auth.get("unattended") is not True
                or not auth.get("reference") or not auth.get("decisions")
                or not all(auth["decisions"].get(k) for k in
                           ("stack_and_dependencies", "design", "storage_and_deletion",
                            "region_units_truck_profile"))):
            raise Halt("authorization_missing")
        if auth.get("bounded_time_usage_accepted") is not True:
            raise Halt("usage_policy_missing")
        # Project config may load external tools/hooks or broader permission
        # profiles. Do not read it or guess: require operator review/removal.
        if (ROOT / ".codex/config.toml").exists():
            raise Halt("project_config_review_required")

    def guards(self, queue, preflight=False):
        if self.stop_signal or self.path("STOP").exists():
            raise Halt("stopped")
        if time.time() >= self.state["deadline"] or time.monotonic() >= self.monotonic_deadline:
            raise Halt("session_timeout")
        if queue["limits"].get("token_limit") is not None and self.state["tokens"] >= queue["limits"]["token_limit"]:
            raise Halt("usage_limit")
        ram, swap, disk = self.probe()
        if ram < (350 if preflight else 150) or disk < 1024 or swap - self.state["swap_baseline"] > 128:
            raise Halt("resources")
        if digest(read_json(self.path("queue.json"))) != self.state["queue_digest"]:
            raise Halt("queue_changed")
        if self.instruction_digest() != self.state["instructions_digest"]:
            raise Halt("instructions_changed")
        if time.monotonic() - self.last_heartbeat >= 5:
            self.checkpoint("heartbeat")

    def instruction_digest(self):
        # Plans can be updated by tasks; AGENTS and executor controls cannot.
        paths = [ROOT / "AGENTS.md", *sorted((ROOT / "automation").glob("*.py")),
                 *sorted((ROOT / "automation").glob("*.mjs")),
                 ROOT / "automation/result.schema.json", ROOT / "automation/APP_CONTRACT.md"]
        return digest([hashlib.sha256(local(p).read_bytes()).hexdigest() for p in paths])

    def prompt(self, queue, task, attempt):
        return ("Work only inside /opt/routepilot/workspace. Follow AGENTS.md and the approved "
                "scope in AUTOMATION_PLAN.md. One development command at a time, no delegation, "
                "parallel workers, background processes, purchases, deployment, system services, "
                "infrastructure, credentials, external apps or provider calls. Do not edit automation/ "
                "or .automation/, AGENTS.md, or .codex/. No installs/network/runtime changes. "
                "Use only synthetic data. Check memory before expensive commands. Stop immediately "
                "on approval needs, sandbox/auth/usage/resource errors; never work around them. "
                "Browser geolocation and optional speech are authorized app capabilities with in-context consent. "
                "Read automation/APP_CONTRACT.md before implementing; independent checks require that public API. "
                "Any necessary unauthorized work: return outcome approval_required. Fix ordinary code/test "
                "defects within your bounded task. Record check evidence and limitations "
                "in TASKS.md and PROJECT_PLAN.md, excluding private data. Return only schema JSON "
                "with the exact acceptance IDs and truthful passed booleans. Outcome retryable "
                "means an ordinary implementation/check failure with a known local correction; "
                "complete requires all checks passed.\n"
                + "Current session authorization is the following validated queue reference; "
                "its existing absolute deadline supersedes only historical session dates in project plans. "
                "It does not grant new operations or extend any budget.\n"
                + json.dumps({"authorization_reference": queue["authorization"]["reference"],
                              "session_id": self.state["session_id"],
                              "deadline_utc": time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime(self.state["deadline"])),
                              "decisions": queue["authorization"]["decisions"], "task": task,
                              "attempt": attempt, "previous_result": self.state.get("last_result")})
                + "\nOn corrective retry, inspect existing changes and fix the failed check; do not repeat unchanged work.\n")

    def consume(self, raw, result, task):
        text = raw.decode("utf-8", errors="replace")
        try:
            event = json.loads(text)
        except ValueError:
            raise Halt("invalid_agent_output") from None
        if not isinstance(event, dict):
            raise Halt("invalid_agent_output")
        kind = event.get("type", "")
        if not isinstance(kind, str):
            raise Halt('invalid_agent_output')
        if kind not in EVENT_TYPES:
            raise Halt("unsupported_agent_event")
        if self.state is not None:
            self.state['last_agent_event'] = kind
        reason, _ = event_signal(event)
        if reason:
            raise Halt(reason)
        item = event.get("item", {})
        if not isinstance(item, dict):
            raise Halt("invalid_agent_output")
        # Inspect execution results and agent messages, not echoed source prompts.
        if kind.startswith("item."):
            if item.get("type") in ("mcp_tool_call", "web_search"):
                raise Halt("external_tool")
            if item.get("type") == "command_execution":
                if (not isinstance(item.get('id'), str) or
                        not isinstance(item.get('aggregated_output', ''), str) or
                        type(item.get('exit_code', 0)) not in (int, type(None))):
                    raise Halt('invalid_agent_output')
                key = item.get("id")
                if kind == "item.started":
                    result["commands"].add(key)
                    if len(result["commands"]) > 1:
                        raise Halt("concurrent_commands")
                if kind == "item.completed":
                    result["commands"].discard(key)
                    reason = command_error_reason(item)
                    if reason:
                        raise Halt(reason)
            if kind == "item.completed" and item.get("type") == "agent_message":
                message = item.get("text", "")
                if not isinstance(message, str):
                    raise Halt('invalid_agent_output')
                try:
                    final = json.loads(message)
                except ValueError:
                    pass
                else:
                    if isinstance(final, dict) and "outcome" in final:
                        result["final"] = final
                        if final["outcome"] == "approval_required":
                            raise Halt("approval_required")
        if kind == "turn.completed":
            usage = event.get("usage", {})
            if not isinstance(usage, dict) or not all(type(usage.get(k)) is int and usage[k] >= 0
                       for k in ("input_tokens", "output_tokens")):
                raise Halt("usage_unknown")
            self.state["tokens"] += usage["input_tokens"] + usage["output_tokens"]
            result["metered"] = True
            self.checkpoint("usage")

    def terminate(self, process):
        # process is an unreaped child/session leader, so its ID cannot be reused.
        try:
            os.killpg(process.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        time.sleep(0.05)
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        try:
            process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            raise Halt("cleanup_unconfirmed") from None

    def validate_result(self, final, task):
        """Persist the exact rejected result and machine-readable failure path."""
        error = None
        if not isinstance(final, dict):
            error = 'result: expected object'
        elif final.get('outcome') not in ('complete', 'retryable', 'blocked'):
            error = 'outcome: expected complete, retryable or blocked'
        else:
            checks = final.get('checks')
            if not isinstance(checks, list):
                error = 'checks: expected array'
            elif any(not isinstance(c, dict) or set(c) != {'id', 'passed'} or
                     not isinstance(c.get('id'), str) or type(c.get('passed')) is not bool for c in checks):
                error = 'checks.items: expected exactly string id and boolean passed'
            elif len(checks) != len(task['acceptance']) or {c['id'] for c in checks} != set(task['acceptance']):
                error = 'checks.ids: must match required acceptance IDs exactly once'
        if error:
            record = {'task': task['id'], 'phase': self.state.get('phase'),
                      'expected_checks': task['acceptance'], 'error': error, 'result': final}
            path = self.path('invalid-result-' + uuid.uuid4().hex + '.json')
            atomic_json(path, record)
            path.chmod(0o600)
            self.state['result_validation_error'] = {'error': error, 'evidence': str(path)}
            raise Halt('invalid_result')

    def failure_signature(self, task, checks):
        return digest([c["id"] for c in checks if not c["passed"]])

    def attempt(self, queue, task, attempt_number, command=None, verifying=False,
                prompt_text=None, process_cwd=None):
        started = time.monotonic()
        self.state.update(exit_code=None, process_evidence=None, last_diagnostic=None,
                          diagnostic_count=0, diagnostics_omitted=0)
        receipt = self.path('guard-' + uuid.uuid4().hex + '.json')
        failure_reason = None
        remaining_task = task.get("budget_seconds", queue["limits"]["task_seconds"]) - self.state["task_elapsed"][task["id"]]
        duration = min(queue["limits"]["attempt_seconds"], remaining_task)
        if verifying:
            duration = min(duration, 120)
        if duration <= 0:
            raise Halt("task_timeout")
        result = {"commands": set(), "final": None, "metered": False}
        env = os.environ.copy()
        # Use the existing ChatGPT account; never fall back to API-key billing.
        env.pop("OPENAI_API_KEY", None)
        env.pop("CODEX_API_KEY", None)
        temporary = self.path("tmp")
        temporary.mkdir(exist_ok=True)
        temporary.chmod(0o700)
        env["TMPDIR"] = str(temporary)
        # Trusted fixed argv only; the queue cannot provide shell commands.
        # The synchronous guard gives crash cleanup an independent lifetime.
        # Small cleanup grace beyond the runner's normal monitored deadline.
        guard_seconds = min(duration, self.state["deadline"] - time.time()) + 1
        guarded_command = [sys.executable, "-B", str(ROOT / "automation/child_guard.py"),
                           str(os.getpid()), str(max(0.001, guard_seconds)), str(self.lock_fd), str(receipt)]
        process = subprocess.Popen(guarded_command + (command or codex_command()), cwd=process_cwd or ROOT, env=env,
                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                   stderr=subprocess.PIPE, start_new_session=True,
                                   pass_fds=(self.lock_fd,))
        self.state["child_pid"] = process.pid
        selector = selectors.DefaultSelector()
        total_output = 0
        try:
            self.checkpoint("child_started")
            payload = (prompt_text.encode() if prompt_text is not None else
                       self.prompt(queue, task, attempt_number).encode() if command is None else b"")
            # Nonblocking prompt/output prevent a silent child from blocking limits.
            for stream in (process.stdin, process.stdout, process.stderr):
                os.set_blocking(stream.fileno(), False)
            if payload:
                selector.register(process.stdin, selectors.EVENT_WRITE)
            else:
                process.stdin.close()
            selector.register(process.stdout, selectors.EVENT_READ)
            selector.register(process.stderr, selectors.EVENT_READ)
            buffers = {process.stdout: b"", process.stderr: b""}
            total_output = 0
            while selector.get_map():
                self.guards(queue)
                if time.monotonic() - started >= duration:
                    raise Halt("task_timeout" if remaining_task <= duration else "attempt_timeout")
                for key, _ in selector.select(POLL):
                    stream = key.fileobj
                    if stream is process.stdin:
                        try:
                            payload = payload[os.write(stream.fileno(), payload[:4096]):]
                        except BrokenPipeError:
                            payload = b""
                        if not payload:
                            selector.unregister(stream)
                            stream.close()
                        continue
                    chunk = os.read(stream.fileno(), 8192)
                    total_output += len(chunk)
                    if total_output > MAX_LOG:
                        raise Halt("output_limit")
                    buffers[stream] += chunk
                    if len(buffers[stream]) > MAX_LINE:
                        raise Halt("output_limit")
                    while b"\n" in buffers[stream] or (not chunk and buffers[stream]):
                        line, _, rest = buffers[stream].partition(b"\n")
                        buffers[stream] = rest
                        if stream is process.stdout:
                            try:
                                self.consume(line, result, task)
                            except Halt as error:
                                self.diagnostic('structured_stdout', line.decode(errors='replace'), error.reason)
                                raise
                        elif line.strip():
                            message = line.decode(errors='replace')
                            reason = stderr_failure(message)
                            self.diagnostic('stderr', message, reason)
                            if reason:
                                raise Halt(reason)
                    if not chunk:
                        selector.unregister(stream)
                # Wait for exit without reaping: cleanup must retain PID ownership.
                exited = os.waitid(os.P_PID, process.pid, os.WEXITED | os.WNOHANG | os.WNOWAIT)
                if exited is not None and not selector.get_map():
                    break
            while os.waitid(os.P_PID, process.pid, os.WEXITED | os.WNOHANG | os.WNOWAIT) is None:
                self.guards(queue)
                if time.monotonic() - started >= duration:
                    raise Halt("attempt_timeout")
                time.sleep(POLL)
            self.guards(queue)
            exit_info = os.waitid(os.P_PID, process.pid, os.WEXITED | os.WNOWAIT)
            self.state["exit_code"] = exit_info.si_status
            if exit_info.si_status != 0 or exit_info.si_code != os.CLD_EXITED:
                raise Halt("agent_exit")
            if not result["metered"]:
                raise Halt("usage_unknown")
            final = result["final"]
            self.validate_result(final, task)
            checks = final['checks']
            self.state["last_result"] = {"outcome": final["outcome"], "checks": checks}
            if final["outcome"] == "complete" and all(c["passed"] for c in checks):
                return True
            if final["outcome"] == "retryable":
                signature = self.failure_signature(task, checks)
                self.state["failures"][signature] = self.state["failures"].get(signature, 0) + 1
                if self.state["failures"][signature] >= 2:
                    raise Halt("repeated_failure")
                return False
            raise Halt("acceptance_failed")
        except Halt as error:
            failure_reason = error.reason
            raise
        finally:
            selector.close()
            # Observe before cleanup; never label a supervisor-induced signal as
            # an agent's voluntary failure. Guard receipts preserve signed exits.
            observed = os.waitid(os.P_PID, process.pid, os.WEXITED | os.WNOHANG | os.WNOWAIT)
            evidence = {'task': task['id'], 'attempt': attempt_number,
                        'phase': 'verification' if verifying else self.state.get('phase', 'coding'),
                        'stop_reason': failure_reason, 'output_bytes': total_output,
                        'exit_source': 'guard_natural' if observed else 'supervisor_cleanup',
                        'guard_exit_before_cleanup': observed.si_status if observed else None,
                        'guard_exit_kind': observed.si_code if observed else None,
                        'agent_exit_code': None, 'cleanup_requested': True}
            if receipt.exists():
                guard = read_json(receipt)
                evidence['agent_exit_code'] = guard.get('agent_exit_code')
                evidence['guard_stage'] = guard.get('stage')
            self.state['process_evidence'] = evidence
            try:
                self.terminate(process)
                evidence['cleanup_exit_code'] = process.returncode
                evidence['cleanup_confirmed'] = True
            finally:
                for stream in (process.stdin, process.stdout, process.stderr):
                    stream.close()
                self.state['child_pid'] = None if process.returncode is not None else process.pid
                self.state['task_elapsed'][task['id']] += time.monotonic() - started
                self.checkpoint('process_finished')

    def run(self, command_factory=None):
        """command_factory is a test-only injection; CLI exposes no command override."""
        with self.lock():
            if self.path("state.json").exists() or self.path("progress.jsonl").exists():
                raise Halt("existing_session_review_required")
            queue = validate_queue(read_json(self.path("queue.json")))
            now = time.time()
            anchor = queue.get("session_started_at", now)
            self.state = {"version": 1, "status": "running", "reason": None,
                          "session_id": uuid.uuid4().hex,
                          "started_at": anchor, "supervisor_started_at": now,
                          "supervisor_pid": os.getpid(), "verification": {},
                          "deadline": anchor + queue["limits"]["session_seconds"],
                          "queue_digest": digest(queue), "instructions_digest": self.instruction_digest(),
                          "attempts": {t["id"]: 0 for t in queue["tasks"]},
                          "task_elapsed": {t["id"]: 0 for t in queue["tasks"]},
                          "completed": [], "active_task": None, "child_pid": None,
                          "tokens": 0, "failures": {}, "swap_baseline": self.probe()[1],
                          "predecessor": queue.get('predecessor')}
            self.monotonic_deadline = time.monotonic() + max(0, self.state["deadline"] - now)
            self.checkpoint("session_started")
            try:
                if command_factory is None:
                    self.authorize(queue)
                for task in queue["tasks"]:
                    self.state["active_task"] = task["id"]
                    for number in (1, 2):
                        self.guards(queue, preflight=True)
                        self.state["attempts"][task["id"]] = number
                        self.state["exit_code"] = None
                        self.checkpoint("attempt_started")
                        command = command_factory(task, number) if command_factory else None
                        passed = (True if task.get('recovery_verify_only') and command_factory is None
                                  else self.attempt(queue, task, number, command))
                        self.checkpoint("attempt_finished")
                        if passed and command_factory is None:
                            self.guards(queue, preflight=True)
                            self.state['phase'] = 'independent_verification'
                            self.checkpoint('verification_started')
                            passed = self.attempt(queue, task, number,
                                [sys.executable, '-B', str(ROOT / 'automation/verify.py'), task['id'],
                                 '--directory', str(self.directory), '--session', self.state['session_id'],
                                 '--attempt', str(number)], verifying=True)
                            self.state['verification'][task['id']] = 'passed' if passed else 'failed'
                            self.state['phase'] = 'coding'
                            self.checkpoint('verification_finished')
                        if not passed and task.get('recovery_verify_only'):
                            raise Halt('recovery_baseline_failed')
                        if passed:
                            self.state["completed"].append(task["id"])
                            self.checkpoint("task_complete")
                            break
                    else:
                        raise Halt("retry_limit")
                self.state.update(status="complete", active_task=None)
                self.checkpoint("session_complete")
                return 0
            except Halt as error:
                return self.block(error.reason)
            except (OSError, ValueError, TypeError, KeyError) as error:
                self.state["runner_exception"] = type(error).__name__
                return self.block("runner_error")

    def status(self):
        path = self.path("state.json")
        state = read_json(path) if path.exists() else {"status": "not_started"}
        state["stop_requested"] = self.path("STOP").exists()
        state["log_directory"] = str(self.directory)
        held = False
        if local(self.lock_path).exists():
            with local(self.lock_path).open('a+') as stream:
                try:
                    fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    held = True
        state['lock_held'] = held
        if state['status'] == 'running':
            age = max(0, time.time() - state.get('updated_at', 0))
            state['heartbeat_age_seconds'] = round(age, 2)
            state['liveness'] = ('active_lock_and_recent_heartbeat' if held and age < 15
                                 else 'stale_heartbeat' if held else 'not_locked')
            if not held:
                state['recorded_status'] = 'running'
                state['status'] = 'interrupted_unreconciled'
        return state

    def stop(self):
        # Persistent latch: no PID-based killing from another process.
        atomic_json(self.path("STOP"), {"requested_at": time.time()})
        return {"status": "stop_requested", "automatic_resume": False}

    def review_stop(self):
        """Read-only review. A lost trigger is never permission to clear a stop."""
        with self.lock():
            state = read_json(self.path("state.json"))
            diagnostic = state.get('last_diagnostic', {})
            evidence = state.get('process_evidence', {})
            has_context = bool(diagnostic.get('event_type') and diagnostic.get('signal_field'))
            return {
                'status': 'review_required', 'automatic_resume': False,
                'session_id': state['session_id'], 'task': state.get('active_task'),
                'recorded_status': state['status'], 'recorded_reason': state.get('reason'),
                'review_reason': ('structured_stop_requires_review' if has_context
                                  else 'original_event_unrecoverable'),
                'event_type': diagnostic.get('event_type', state.get('last_agent_event')),
                'signal_field': diagnostic.get('signal_field'),
                'operation': diagnostic.get('operation', 'unknown'),
                'agent_exit_code': evidence.get('agent_exit_code'),
                'exit_source': evidence.get('exit_source'),
                'completed': state['completed'], 'verification': state.get('verification', {}),
                'attempts': state['attempts'], 'deadline': state['deadline'],
                'deadline_utc': time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime(state['deadline'])),
                'remaining_seconds': max(0, int(state['deadline'] - time.time())),
                'project_lock_free': True,
            }

    def recover(self):
        with self.lock():
            self.state = read_json(self.path("state.json"))
            if self.state["status"] == "running":
                # The acquired inherited lock establishes that the old group no
                # longer owns the project; no stale PID is signalled or trusted.
                self.state['interruption_evidence'] = {
                    'recorded_child_pid': self.state.get('child_pid'),
                    'exit_source': 'unknown_after_supervisor_interruption',
                    'agent_exit_code': None, 'project_lock_reacquired': True}
                self.state['child_pid'] = None
                return self.block("interrupted")
            return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("run", "status", "stop", "recover", "review-stop"))
    parser.add_argument('--directory', help='Project-local session records (global project lock)')
    parser.add_argument("--probe", action="store_true", help="Use the harmless disconnect-probe records")
    parser.add_argument("--probe-directory", help="Project-local records for an isolated simulation")
    args = parser.parse_args()
    if args.probe_directory and not args.probe:
        parser.error('--probe-directory requires --probe')
    probe_directory = local(args.probe_directory) if args.probe_directory else ROOT / '.automation/disconnect-probe'
    if args.directory and args.probe:
        parser.error('--directory cannot be combined with --probe')
    runner = Runner(probe_directory if args.probe else args.directory)
    def stop_signal(_number, _frame):
        runner.stop_signal = True
    signal.signal(signal.SIGTERM, stop_signal)
    signal.signal(signal.SIGINT, stop_signal)
    signal.signal(signal.SIGHUP, stop_signal)
    try:
        if args.command == "run":
            if args.probe:
                from probe import factory
                return runner.run(lambda task, number: factory(task, number, runner.directory))
            return runner.run()
        if args.command == "review-stop":
            print(json.dumps(runner.review_stop(), indent=2))
            return 2
        if args.command == "recover":
            return runner.recover()
        print(json.dumps(runner.status() if args.command == "status" else runner.stop(), indent=2))
        return 0
    except (Halt, OSError, ValueError, KeyError, TypeError) as error:
        print(json.dumps({"status": "blocked", "reason": error.reason if isinstance(error, Halt)
                          else "invalid_or_unavailable_metadata"}), file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
