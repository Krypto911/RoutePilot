/*
The contents of this file are subject to the Common Public Attribution License Version
1.0 (the “License”); you may not use this file except in compliance with the License.
You may obtain a copy of the License at https://opensource.org/license/CPAL-1.0. The
License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have
been added to cover use of software over a computer network and provide for limited
attribution for the Original Developer. In addition, Exhibit A has been modified to be
consistent with Exhibit B.
Software distributed under the License is distributed on an “AS IS” basis, WITHOUT
WARRANTY OF ANY KIND, either express or implied. See the License for the specific
language governing rights and limitations under the License.
The Original Code is RoutePilot.
The Initial Developer of the Original Code is Krypto911. All portions of the code
written by Krypto911 are Copyright (c) 2026 Krypto911. All Rights Reserved.
*/
const $ = (id) => document.getElementById(id);
const labels = {verified_complete:'Verified complete',in_progress:'In progress',awaiting_review:'Awaiting review',blocked:'Blocked',not_started:'Not started'};
let receivedAt = 0;
let busy = false;
function node(tag,text,kind) { const n=document.createElement(tag); if(text!==undefined)n.textContent=text;if(kind)n.className=kind;return n; }
function line(parent,label,value) { parent.append(node('dt',label),node('dd',value)); }
function time(value) { return value ? new Date(value).toLocaleString() : 'Not recorded'; }
function render(data) {
  const activity=$('activity');activity.replaceChildren();
  line(activity,'Live supervisor',data.activity.supervisor==='active'?'Active with a recent heartbeat':data.activity.supervisor==='not_running'?'Not running':'Unknown — lock or heartbeat needs review');
  line(activity,'Active model executions',data.activity.active_model_calls===null?'Unknown':String(data.activity.active_model_calls));
  line(activity,'Configured total model limit',String(data.activity.configured_concurrency));
  for (const worker of data.activity.workers || []) line(activity,worker.task,`${worker.role} · ${worker.phase} · ${time(worker.last_heartbeat)}`);
  line(activity,'Active role',data.activity.active_role || 'None confirmed');
  line(activity,'Last recorded heartbeat',`${time(data.activity.last_heartbeat)}${data.activity.heartbeat_stale?' — STALE':''}`);
  line(activity,'Record source',data.source);
  line(activity,'Recorded state',data.recorded_status);
  line(activity,'Session deadline',`${time(data.deadline)} (${data.deadline})`);
  line(activity,'Time remaining at refresh',data.remaining_seconds===0?'Expired':`${Math.floor(data.remaining_seconds/3600)}h ${Math.floor(data.remaining_seconds%3600/60)}m`);
  line(activity,'Last refreshed',time(data.generated_at));
  $('tasks').replaceChildren();
  for(const task of data.tasks) {
    const row=node('tr');const title=node('td');title.append(node('strong',`${task.id} · ${task.name}`));
    const state=node('td');state.append(node('span',labels[task.state] || 'Unknown',`badge ${task.state}`));
    const owner=node('td');owner.append(node('strong',task.assigned_agent),node('p',task.assignment_basis,'muted'));
    const evidence=node('td');evidence.append(node('p',task.latest_result));
    if(task.verification)evidence.append(node('p',`${task.verification.source} · ${time(task.verification.at ? task.verification.at*1000 : null)}`,'muted'));
    if(task.blocker)evidence.append(node('p',task.blocker,'warning'));
    if(task.historical_note)evidence.append(node('p',task.historical_note,'muted'));
    evidence.append(node('p',`${task.attempts}/2 attempts recorded · Deadline ${time(task.task_deadline)}`,'muted'));
    row.append(title,state,owner,evidence);$('tasks').append(row);
  }
  $('features').replaceChildren();
  for(const feature of data.features) {
    const card=node('article');card.append(node('span',feature.verified?'Verified prototype feature':'Placeholder / not accepted',`badge ${feature.verified?'verified_complete':'not_started'}`),node('h3',feature.name),node('p',feature.detail));
    const link=node('a',feature.verified?'Open feature':'Inspect placeholder');link.href=feature.url;card.append(link);$('features').append(card);
  }
  $('limits').replaceChildren(...data.limitations.map(text=>node('li',text)));
}
async function refresh() {
  if(busy)return;busy=true;
  const control=new AbortController();const timer=setTimeout(()=>control.abort(),4000);
  try {
    const response=await fetch('/_dev/status.json',{cache:'no-store',signal:control.signal});
    if(!response.ok)throw Error('unavailable');const data=await response.json();render(data);receivedAt=Date.now();
    $('connection').textContent=data.records_available?'Connected · Real project records refreshed.':'Connected, but project records are unavailable. No progress is inferred.';
    $('connection').className=data.records_available?'connected':'warning';
  } catch {
    $('connection').textContent=receivedAt?'Offline or unavailable — displayed records are stale. Last successful refresh: '+new Date(receivedAt).toLocaleString():'Offline or unavailable — no project status has been verified.';
    $('connection').className='warning';
  } finally { clearTimeout(timer);busy=false; }
}
$('refresh').addEventListener('click',refresh);
window.addEventListener('online',refresh);
window.addEventListener('offline',()=>{$('connection').textContent='Browser is offline — displayed records may be stale.';$('connection').className='warning';});
setInterval(()=>{if(receivedAt&&Date.now()-receivedAt>15000){$('connection').textContent='Stale — no successful refresh in the last 15 seconds.';$('connection').className='warning';}refresh();},5000);
refresh();
