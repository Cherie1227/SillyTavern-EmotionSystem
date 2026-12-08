import { sha256 } from '../history/digest.js';
import { decisionDeadline, opportunityClosed } from './opportunity.js';

/** The judge supplies the relationship between conditions; each condition refers back to its own words. */
export function normalizeOpportunityPlan(raw, actionQuote) {
    if (!raw || !['single', 'all', 'any'].includes(raw.mode) || !Array.isArray(raw.conditions)
        || typeof actionQuote !== 'string') return null;
    const list = raw.conditions;
    if (raw.mode === 'single' ? list.length !== 1 : list.length < 2) return null;
    const used = new Set();
    const conditions = [];
    for (const item of list) {
        const quote = typeof item?.quote === 'string' ? item.quote.trim() : '';
        if (!['time', 'fact'].includes(item?.kind) || !quote || !actionQuote.includes(quote) || used.has(quote)) return null;
        used.add(quote);
        conditions.push({ kind: item.kind, quote });
    }
    return { mode: raw.mode, conditions };
}

export function registerOpportunityPlan(action, raw, storyMinute) {
    const plan = normalizeOpportunityPlan(raw, action.quote);
    action.plan = plan;
    if (!plan) return;
    const dates = [];
    for (const condition of plan.conditions) {
        condition.status = 'pending';
        if (condition.kind !== 'time') continue;
        const due = decisionDeadline(condition.quote, storyMinute, true);
        if (due !== null) {
            condition.dueMinute = due;
            dates.push(due);
        }
    }
    // Pick the appointment horizon for the urgency curve; availability still checks every named condition.
    if (dates.length) action.dueMinute = dates.reduce(plan.mode === 'all'
        ? (a, b) => Math.max(a, b) : (a, b) => Math.min(a, b));
}

export function pendingOpportunityPlan(motivation) {
    const action = motivation?.lastAction;
    return Boolean(action && Object.hasOwn(action, 'plan') && !action.plan?.opened && !action.cancelled
        && motivation.response !== 'none' && !opportunityClosed(motivation));
}

export function conditionChangeKey(event, desireId) {
    return JSON.stringify([event.evidenceId, desireId, event.kind, event.actionRef, event.conditionQuote]);
}

/** Apply final observations in source order, preserving the evidence for each fact independently. */
export function recordPlanChange(motivation, event) {
    const action = motivation.lastAction;
    if (!action || !event.actionRef || event.actionRef !== motivation.lastActionEvidence || action.cancelled
        || action.plan?.opened || motivation.response === 'none' || opportunityClosed(motivation)) return false;
    const evidence = { evidenceId: event.evidenceId, messageRef: event.messageRef, quote: event.quote };
    if (event.kind === 'cancelOpportunity') {
        motivation.lastAction = { ...action, cancelled: evidence };
        return true;
    }
    const plan = action.plan;
    if (!plan || !['met', 'blocked'].includes(event.status)) return false;
    const index = plan.conditions.findIndex(c => c.kind === 'fact' && c.quote === event.conditionQuote);
    if (index < 0) return false;
    if (plan.conditions[index].status === event.status) return true;
    const conditions = [...plan.conditions];
    conditions[index] = { ...conditions[index], status: event.status, evidence };
    motivation.lastAction = { ...action, plan: { ...plan, conditions } };
    return true;
}

export function settleOpportunityPlan(desire, storyMinute, consumed) {
    const m = desire.motivation;
    if (desire.lifecycle !== 'active' || !pendingOpportunityPlan(m) || !m.lastAction.plan) return;
    const action = m.lastAction, plan = action.plan;
    const conditions = plan.conditions.map(c => c.kind === 'time' && c.status !== 'met' && Number.isSafeInteger(storyMinute)
        && Number.isSafeInteger(c.dueMinute) && storyMinute >= c.dueMinute ? { ...c, status: 'met', observedMinute: storyMinute } : c);
    const met = c => c.status === 'met';
    const opened = plan.mode === 'any' ? conditions.some(met) : conditions.every(met);
    if (!opened && conditions.every((c, i) => c === plan.conditions[i])) return;
    m.lastAction = { ...action, plan: { ...plan, conditions, ...(opened && { opened: true }) } };
    if (opened) {
        m.response = 'none';
        desire.urgencyCue = 'rising';
        consumed.add(JSON.stringify([sha256(JSON.stringify([desire.id, m.lastActionEvidence, 'opportunityPlan'])), desire.id, 'reply']));
    }
}
