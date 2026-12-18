// Major incidents (ServiceNow Major Incident Management) for the Service status page and the banner.
//
// Which incidents count as "major":
//  - SN_MAJOR_INCIDENT_QUERY when set (an encoded query, e.g. priority=1), else
//  - major_incident_state=accepted when the Major Incident Management plugin is active, else
//  - priority=1 (critical) incidents.
// Every employee sees these, so only service-level fields are returned (never caller, assignee or
// work notes). Updates are the incident's customer-visible comments, which MIM uses to communicate.
import { config } from '../config.js';
import { snow, getCaller } from './servicenow.js';

const sn = config.servicenow;
const q = (o) => new URLSearchParams({ sysparm_display_value: 'true', sysparm_exclude_reference_link: 'true', ...o });
const ID = /^[0-9a-f]{32}$/i;
const FIELDS = 'sys_id,number,short_description,state,priority,impact,business_service,cmdb_ci,opened_at,resolved_at,sys_updated_on';
const CLOSED_STATES = '6,7,8'; // Resolved, Closed, Canceled

let mode = { at: 0, value: null };
async function majorQuery() {
  if (sn.majorIncidentQuery) return { query: sn.majorIncidentQuery, source: 'custom' };
  if (!mode.value || Date.now() - mode.at > 30 * 60_000) {
    // Is Major Incident Management active? Ask for its field on one incident: the Table API only
    // returns fields that exist (needs no access to sys_dictionary, which integration accounts often lack).
    let mim = false;
    try {
      const r = await snow(`/api/now/table/incident?${q({ sysparm_fields: 'sys_id,major_incident_state', sysparm_limit: '1', sysparm_display_value: 'false' })}`);
      mim = !!r[0] && Object.prototype.hasOwnProperty.call(r[0], 'major_incident_state');
    } catch (e) {
      console.error(`[major] could not check for Major Incident Management: ${e.message.slice(0, 200)}`);
    }
    console.log(`[major] Major Incident Management ${mim ? 'is active: showing declared major incidents' : 'is not active: showing priority 1 incidents'}`);
    mode = { at: Date.now(), value: mim ? 'mim' : 'priority' };
  }
  return mode.value === 'mim' ? { query: 'major_incident_state=accepted', source: 'mim' } : { query: 'priority=1', source: 'priority' };
}

const shape = (i) => ({
  id: i.sys_id,
  number: i.number,
  title: i.short_description,
  state: i.state,
  impact: i.impact || null,
  service: i.business_service || i.cmdb_ci || null,
  started: i.opened_at,
  resolved: i.resolved_at || null,
  updated: i.sys_updated_on,
});

async function updates(ids) {
  if (!ids.length) return {};
  const rows = await snow(`/api/now/table/sys_journal_field?${q({ sysparm_query: `name=incident^element=comments^element_idIN${ids.join(',')}^ORDERBYDESCsys_created_on`, sysparm_fields: 'element_id,value,sys_created_on', sysparm_limit: '200', sysparm_display_value: 'false' })}`);
  const by = {};
  for (const r of rows) (by[r.element_id] ||= []).push({ text: r.value, at: r.sys_created_on });
  return by;
}

async function affectedCounts(ids, caller) {
  if (!ids.length) return { counts: {}, mine: new Set() };
  const [stats, mine] = await Promise.all([
    snow(`/api/now/stats/incident?${new URLSearchParams({ sysparm_query: `parent_incidentIN${ids.join(',')}`, sysparm_group_by: 'parent_incident', sysparm_count: 'true' })}`).catch(() => []),
    caller ? snow(`/api/now/table/incident?${q({ sysparm_query: `parent_incidentIN${ids.join(',')}^caller_id=${caller}`, sysparm_fields: 'parent_incident', sysparm_display_value: 'false', sysparm_limit: '50' })}`).catch(() => []) : [],
  ]);
  const counts = {};
  for (const g of Array.isArray(stats) ? stats : []) counts[(g.groupby_fields || [])[0]?.value] = Number(g.stats?.count) || 0;
  return { counts, mine: new Set(mine.map((r) => (typeof r.parent_incident === 'object' ? r.parent_incident.value : r.parent_incident))) };
}

// Open major incidents, plus those resolved in the last 24 hours.
export async function list(user) {
  const { query, source } = await majorQuery();
  const since = new Date(Date.now() - 24 * 3600_000).toISOString().replace('T', ' ').slice(0, 19);
  const [open, recent] = await Promise.all([
    snow(`/api/now/table/incident?${q({ sysparm_query: `${query}^stateNOT IN${CLOSED_STATES}^ORDERBYDESCopened_at`, sysparm_fields: FIELDS, sysparm_limit: '20' })}`),
    snow(`/api/now/table/incident?${q({ sysparm_query: `${query}^stateIN6,7^resolved_at>=${since}^ORDERBYDESCresolved_at`, sysparm_fields: FIELDS, sysparm_limit: '10' })}`),
  ]);
  const all = [...open, ...recent];
  const ids = all.map((i) => i.sys_id);
  const caller = await getCaller(user).catch(() => null);
  const [notes, aff] = await Promise.all([updates(ids), affectedCounts(ids, caller)]);
  const full = (i) => ({ ...shape(i), updates: (notes[i.sys_id] || []).slice(0, 5), affected: aff.counts[i.sys_id] || 0, iAmAffected: aff.mine.has(i.sys_id) });
  return { source, open: open.map(full), recent: recent.map(full), checkedAt: new Date().toISOString() };
}

// "I'm affected too": a child incident for this user, linked to the major incident.
export async function reportAffected(user, id, { note }) {
  if (!ID.test(id)) throw Object.assign(new Error('Incident not found'), { status: 404 });
  const { query } = await majorQuery();
  const [mi] = await snow(`/api/now/table/incident?${q({ sysparm_query: `${query}^sys_id=${id}^stateNOT IN${CLOSED_STATES}`, sysparm_fields: 'sys_id,number,short_description,business_service,cmdb_ci', sysparm_display_value: 'false', sysparm_limit: '1' })}`);
  if (!mi) throw Object.assign(new Error('This major incident is no longer open.'), { status: 404 });
  const caller = await getCaller(user);
  const dup = await snow(`/api/now/table/incident?${q({ sysparm_query: `parent_incident=${id}^caller_id=${caller}`, sysparm_fields: 'number', sysparm_limit: '1' })}`);
  if (dup.length) return { ok: true, number: dup[0].number, already: true };
  const t = await snow(`/api/now/table/incident?${q({})}`, {
    method: 'POST',
    body: {
      caller_id: caller,
      parent_incident: id,
      short_description: `Affected by ${mi.number}: ${mi.short_description}`.slice(0, 160),
      description: note || 'Reported from Hexaware Aura: I am affected by this major incident.',
      business_service: mi.business_service || undefined,
      cmdb_ci: mi.cmdb_ci || undefined,
      contact_type: 'self-service',
      impact: '3',
      urgency: '3',
    },
  });
  return { ok: true, number: t.number, id: t.sys_id };
}
