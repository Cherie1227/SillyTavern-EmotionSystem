import { createTurnId, hashString } from './prompt.js';
import { messageBelongsToPlayer } from './profiles.js';
import { createCharacterState } from './state.js';
import { getPersonalityView, readPersonality } from './personality.js';
import { personalityFields } from './personality-workflow.js';
import { applyRelationship, getRelationshipView, readRelationship } from './relationship.js';
import { relationshipBackground, relationshipCardKey, relationshipRequest, readRelationshipResponse } from './relationship-analysis.js';
import { observedRelationshipValue } from './relationship-development.js';
import { relationshipContextKey } from './relationship-summary.js';
import { worldEntryId } from './worldbooks.js';

function indexOfTurn(id) {
    const match = /^m(\d+)-s/.exec(id || '');
    return match ? Number(match[1]) : -1;
}

function validEntry(entry) {
    return entry && entry.trackingEnabled !== false && entry.characterKind !== 'user';
}

function collectHistory(host, player, cutoff) {
    const chat = host.chat(), rows = [];
    // In older chats, floors may precede plugin activation. Only include the
    // recorded player's visible branch up to the initialization cutoff.
    const timeline = new Map((host.getState().personalityTimeline || []).map(t => [t.turnId,t]));
    let activePlayer = false;
    for (let i=0; i<=cutoff && i<chat.length; i++) {
        const message = chat[i];
        if (!message || message.is_system || !String(message.mes || '').trim()) continue;
        if (message.is_user) activePlayer = messageBelongsToPlayer(message, player);
        const turnId = createTurnId(i,message);
        const owner = timeline.get(turnId)?.playerKey;
        if (owner) activePlayer = owner === player.key;
        if (!activePlayer) continue;
        const text = host.historyText ? host.historyText(message) : host.input(i).targetMessage?.text;
        if (text) rows.push({ turnId, messageIndex:i, name:message.name || '', isUser:Boolean(message.is_user), text });
    }
    return rows;
}

function playerContext(messages, host, player) {
    if (!messages?.length) return [];
    const chat = host.chat();
    const timeline = new Map((host.getState().personalityTimeline || []).map(row => [row.turnId,row.playerKey]));
    const first = messages[0].messageIndex, last = messages.at(-1).messageIndex;
    if (!Number.isInteger(first) || !Number.isInteger(last)) return [];
    let start = first;
    while (start > 0 && !chat[start]?.is_user) start--;
    const visible = new Set();
    let active = false;
    for (let i=start; i<=last; i++) {
        const row = chat[i];
        if (!row || row.is_system) continue;
        if (row.is_user) active = messageBelongsToPlayer(row,player);
        const owner = timeline.get(createTurnId(i,row));
        if (owner) active = owner === player.key;
        if (active) visible.add(i);
    }
    return messages.filter(row => visible.has(row.messageIndex)).map(row => ({
        ...row, turnId: createTurnId(row.messageIndex, chat[row.messageIndex]),
    }));
}

function filterSnapshot(snapshot, characterId, playerKey, turnId) {
    if (!snapshot || (snapshot.actor && snapshot.actor !== characterId)
        || (snapshot.playerKey && snapshot.playerKey !== playerKey) || (snapshot.turnId && turnId && snapshot.turnId !== turnId)) return {};
    return snapshot;
}

function inputSources(host, actor, turnId, useLive) {
    const raw = host.relationshipSourcesForTurn?.(useLive ? '' : turnId, useLive ? -1 : indexOfTurn(turnId), actor.characterId) || {};
    const end = filterSnapshot(raw,actor.characterId,actor.player.key,turnId);
    const pre = filterSnapshot(end.pre,actor.characterId,actor.player.key,turnId);
    const world = host.worldInfoForTurn?.(turnId);
    const worldInfo = world?.turnId === turnId ? world : { turnId, status:'missing', entries:[] };
    const worldRules = Object.fromEntries((worldInfo.entries || []).filter(w => !w.disabled && w.sourceType === 'world' && w.content)
        .map(w => [`world:${w.entryId || w.uid}`,w.content]));
    const card = pre.profileFields ?? end.profileFields ?? personalityFields(host.getEntry(actor.characterId)) ?? {};
    const stableFields = Object.fromEntries(Object.entries(card).filter(([key]) => !key.startsWith('world:')));
    Object.assign(stableFields, pre.definitions || {}, end.definitions || {});
    const activeWorld = { ...Object.fromEntries(Object.entries(card).filter(([key]) => key.startsWith('world:'))), ...worldRules };
    const revokedWorldSources = [...new Set((worldInfo.omitted || [])
        .filter(row => row?.uid != null && ['disabled','empty','entry-unavailable','not-selected'].includes(row.reason))
        .map(row => 'world:' + worldEntryId(row.book, row.uid)))].sort();
    for (const key of revokedWorldSources) delete activeWorld[key];
    const profileFields = { ...stableFields, ...activeWorld };
    const bindings = end.bindings || pre.bindings || [];
    const cardKey = relationshipCardKey(stableFields,actor.player,bindings);
    // Scene activation is a separate cache dimension; it must not be
    // mistaken for a new author/pair contract or erase durable readings.
    const worldKey = Object.keys(activeWorld).length || revokedWorldSources.length
        ? hashString(JSON.stringify([relationshipCardKey(activeWorld, actor.player), revokedWorldSources])) : '';
    return { end, pre, worldInfo, profileFields, bindings, cardKey, worldKey, revokedWorldSources };
}

function hostReadings(snapshot, actor, phase) {
    return (snapshot.readings || []).filter(row => row && row.actor === actor.characterId
        && row.playerKey === actor.player.key && row.key && row.value != null
        && ['number','string','boolean'].includes(typeof row.value)).map(row => {
            const binding = (snapshot.bindings || []).find(candidate => candidate.key === row.key
                && (candidate.scope || '') === (row.scope || '')
                && (candidate.subjectSide || 'actor') === (row.subjectSide || 'actor'));
            return { ...row, field:row.field || 'custom', binding:row.key, phase:row.phase || snapshot.phase || phase,
                ...(binding?.locator ? { locator: binding.locator } : {}) };
        });
}

function compactPersonality(character, playerKey, index) {
    const model = readPersonality(character.personality);
    const prior = row => !row.turnId || indexOfTurn(row.turnId) < index;
    const effective = getPersonalityView({ ...model, playerKey, baselines:model.baselines.filter(prior), notes:model.notes.filter(prior),
        observations:model.observations.filter(prior) },'user');
    const speedSources = {};
    const remember = (id,quote) => {
        if (quote) speedSources[`profile:${id}:${hashString(quote)}`] = quote;
    };
    for (const facet of effective.facets) {
        const quote = facet.changes?.at(-1)?.quote || facet.establishedQuote;
        remember(facet.id, quote);
    }
    // Conditional traits remain visible with their qualifiers. An unqualified
    // citation cannot establish that this floor meets a local condition.
    const notes = effective.notes.filter(note => note.type !== 'habit' && note.status !== 'observation');
    for (const note of notes) {
        if (['baseline','established'].includes(note.status) && !note.condition && !note.domain && !note.trigger && !note.exception && note.scope !== 'situation') {
            remember(note.type, note.quote);
        }
    }
    return { speedSources, fields:effective.facets.filter(row => row.current != null || row.direction != null || row.local.length)
        .map(({id,label,current,direction,trend,local}) => ({ id,label,current,direction,trend,
            conditional:local.map(({condition,scope,scopeKey,domain,target,current,direction}) => ({condition,scope,scopeKey,domain,target,current,direction})) })),
        notes:notes.map(({type,meaning,audience,target,scope,scopeKey,domain,condition,trigger,reactions,exception}) =>
            ({type,meaning,audience,target,scope,scopeKey,domain,condition,trigger,reactions,exception})) };
}

function relevantTurns(state, actor, chat) {
    return (state.personalityTimeline || []).filter(row => (!row.playerKey || row.playerKey === actor.player.key)
        && (row.relationshipCharacterIds || row.characterIds || []).includes(actor.characterId))
        .map(row => ({ turnId:row.turnId, index:indexOfTurn(row.turnId) }))
        .filter(({turnId,index}) => chat[index] && !chat[index].is_user && !chat[index].is_system && createTurnId(index,chat[index]) === turnId)
        .sort((a,b) => a.index-b.index);
}

function lastVisible(chat) {
    for (let i=chat.length-1;i>=0;i--) if (!chat[i]?.is_system && String(chat[i]?.mes || '').trim()) return i;
    return -1;
}

function compactView(view) {
    const fields = view.fields.map(row => !row.initialDefault ? row : { ...row,
        value: observedRelationshipValue(row), rawValue: observedRelationshipValue(row, true),
        baseline: null, openingValue: null, openingRawValue: null });
    return { fields, facts:view.facts, stages:view.stages, stageDefinitions:view.stageDefinitions, rules:view.rules,
        relationshipContext:view.relationshipContext,
        commitments: view.commitments.slice(0, 16).map(({ events, ...entry }) => entry),
        history:(view.events || []).map(({ eventId, field, scope, kind, quote, currentQuote, reason }) =>
            ({ eventId, field, scope, kind, quote, currentQuote, reason })) };
}

export async function runRelationshipAnalysis(characterId, host, current = () => true, { observationTurnId = '', refreshBaseline = false } = {}) {
    const entry=host.getEntry(characterId);
    if (!validEntry(entry)) throw new Error('这名角色尚未开启关系追踪。');
    const player=host.getPlayer();
    const actor={characterId, characterName:entry.characterName, player};
    const active=() => current() && host.getPlayer().key === player.key && validEntry(host.getEntry(characterId));
    const character=state => state.characters[characterId] || createCharacterState(characterId,entry.characterName,entry.characterKind);
    const view=() => getRelationshipView(character(host.getState()).relationship,player.key);
    const result={baseline:false, observed:false};

    async function commit(report, source, eventIndex) {
        if (!active()) return false;
        const state=host.getState(), currentCharacter=character(state);
        if (source.turnId && (!relevantTurns(state,actor,host.chat()).some(row => row.turnId === source.turnId)
            || (!observationTurnId && view().processedTurns?.includes(source.turnId)))) return false;
        if (source.historyRows?.some(row => !host.chat()[row.messageIndex] || createTurnId(row.messageIndex,host.chat()[row.messageIndex]) !== row.turnId)) return false;
        const saveReport = c => {
            c.relationship = applyRelationship(c.relationship, report, { ...source, replaceObservation: Boolean(observationTurnId && source.turnId) });
        };
        saveReport(currentCharacter);
        state.characters[characterId]=currentCharacter;
        for (const snap of state.snapshots || []) {
            const index=indexOfTurn(snap.turnId);
            // A snapshot stores the state before its floor. A card compiled
            // against the old-chat cutoff can only be copied forward from it.
            if (index<=eventIndex || !snap.characters) continue;
            if (!snap.characters[characterId] && !source.turnId && entry.characterKind === 'card') {
                snap.characters[characterId]=createCharacterState(characterId,entry.characterName,entry.characterKind);
            }
            if (snap.characters[characterId]) saveReport(snap.characters[characterId]);
        }
        state.revision++;
        await host.save(state);
        return true;
    }

    async function evaluate(payload, isBaseline) {
        const trace={};
        try {
            const {messages,schema}=relationshipRequest(payload,isBaseline);
            const raw=await host.request(messages,schema,{kind:isBaseline?'relationship-baseline':'relationship-observation',
                characterId,turnId:payload.turnId || '',trace});
            return readRelationshipResponse(raw,payload,isBaseline);
        } catch (error) { trace.fail?.(error); throw error; }
    }

    let recoveredBaseline;
    const matchesSources = (left, right) => left.cardKey === right.cardKey && left.worldKey === right.worldKey;
    async function baseline(inputs,cutoff,effectiveIndex,live,force = false) {
        recoveredBaseline = undefined;
        const before = view();
        const turnId = inputs.worldInfo.turnId;
        // Recovering a skipped earlier floor must not replace a newer
        // author's table in the live state or its later undo snapshots.
        const recovering = !live && before.processedTurns.some(id => indexOfTurn(id) > indexOfTurn(turnId));
        const snapshot = recovering && host.getState().snapshots?.find(row => row.turnId === turnId);
        const priorModel = snapshot?.characters?.[characterId]?.relationship;
        if (recovering && priorModel && matchesSources(getRelationshipView(priorModel, player.key), inputs)) {
            recoveredBaseline = priorModel;
            return true;
        }
        if (observationTurnId && before.cardKey || !force && !recovering && matchesSources(before, inputs)) return true;
        const profile = live && force && readRelationship(character(host.getState()).relationship).profiles.find(row => row.playerKey === player.key);
        const contextSources = [...(profile?.facts || []), ...(profile?.events || [])]
            .filter(row => row.key === relationshipContextKey).flatMap(row => [row.source, row.basisSource]);
        const knownSources = live && force ? [...new Set([...Object.keys(inputs.profileFields),
            ...(profile?.baselines || []).map(row => row.source), ...contextSources].filter(key => key.startsWith('world:')))] : [];
        const knownWorldSources = knownSources.length ? await host.readRelationshipWorldSources?.(knownSources) : undefined;
        if (!active()) return false;
        const profileFields = { ...inputs.profileFields };
        // A saved activation is tied to the text present when it fired. A
        // live edit or disable cannot reuse it to enable new/removed rules.
        for (const [key, original] of Object.entries(knownWorldSources || {})) {
            if (Object.hasOwn(profileFields, key) && profileFields[key] !== original) delete profileFields[key];
        }
        const historyRows = collectHistory(host,player,cutoff);
        const cutoffTurnId = historyRows.at(-1)?.turnId || '';
        const payload = {...actor,cardKey:inputs.cardKey,profileFields,bindings:inputs.bindings,
            historyRows,cutoffTurnId,currentPersonality:compactPersonality(character(host.getState()),player.key,cutoff+1)};
        const report = Object.keys(profileFields).length || historyRows.length || inputs.bindings.length
            ? await evaluate(payload,true) : {baselines:[], facts:[], stages:[], stageDefinitions:[], rules:[]};
        const recheckedWorldSources = knownSources.length ? await host.readRelationshipWorldSources?.(knownSources) : undefined;
        if (knownSources.some(key => knownWorldSources?.[key] !== recheckedWorldSources?.[key])) return false;
        if (!active() || !matchesSources(inputSources(host,actor,turnId,live), inputs)) return false;
        const source = {cardKey:inputs.cardKey,playerKey:player.key,profileFields,requireMetricSubject:true,
            worldKey: inputs.worldKey, revokedWorldSources: inputs.revokedWorldSources, knownWorldSources,
            actorNames:[characterId,entry.characterName],playerNames:[player.key,player.name,...(player.aliases || [])],
            bindings:inputs.bindings,historyRows,cutoffTurnId,order:effectiveIndex};
        if (recovering) {
            recoveredBaseline = applyRelationship(priorModel || character(host.getState()).relationship,report,source);
            return true;
        }
        const saved = await commit(report,source,effectiveIndex);
        result.baseline ||= saved;
        return saved;
    }

    if (!active()) return result;
    const existing=view();
    // When a pre-installation floor is edited its replacement has a new id.
    // Rebuild through the floor before the first settled observation. A
    // deleted cutoff alone cannot identify an edited replacement.
    const settled=(existing.processedTurns || []).map(indexOfTurn).filter(i => i >= 0);
    const initialCutoff=!existing.cardKey && settled.length ? settled.reduce((a,b) => Math.min(a,b))-1
        : indexOfTurn(existing.cutoffTurnId);
    const pending=relevantTurns(host.getState(),actor,host.chat())
        .filter(row => observationTurnId ? row.turnId === observationTurnId : !existing.processedTurns?.includes(row.turnId) && row.index>initialCutoff);
    if (observationTurnId && (!pending.length || initialCutoff >= pending[0].index)) {
        throw new Error('本楼缺少可独立重算的关系观察记录，或已被计入旧关系建档。');
    }
    // On first use establish the current branch from prior floors in one
    // request. Analyze its newest eligible narrative separately as this turn.
    const firstRun=!existing.cardKey && !existing.processedTurns?.length;
    const turns=firstRun ? pending.slice(-1) : pending;
    if (!turns.length) {
        const end=lastVisible(host.chat()), id=end>=0 ? createTurnId(end,host.chat()[end]) : '';
        const inputs=inputSources(host,actor,id,true);
        await baseline(inputs,firstRun ? end : initialCutoff,end,true,refreshBaseline);
        return result;
    }
    for (const {turnId,index} of turns) {
        if (!active()) break;
        const inputs=inputSources(host,actor,turnId,false);
        const cutoff=firstRun ? index-1 : initialCutoff;
        if (!await baseline(inputs,cutoff,index-1,false)) break;
        const { targetMessage,contextMessages }=host.input(index);
        const state=host.getState();
        const snapshot=state.snapshots?.find(snap => snap.turnId===turnId);
        const historical=snapshot?.characters?.[characterId] || character(state);
        const goals=snapshot?.characters?.[characterId]?.desires || {};
        const stored=recoveredBaseline || snapshot?.characters?.[characterId]?.relationship;
        const hasBaseline=stored?.profiles?.some(p => p.playerKey===player.key && p.cardKey);
        const prev=getRelationshipView(hasBaseline ? stored : character(state).relationship,player.key,{beforeTurnId:turnId});
        const directPair = host.directCharacterId?.() === characterId;
        const contextRows = playerContext(contextMessages,host,player);
        const payload={...actor,turnId,targetMessage,directPair,contextMessages:contextRows,profileFields:inputs.profileFields,worldInfo:inputs.worldInfo,
            currentRelationship:compactView(prev),currentPersonality:compactPersonality(historical,player.key,index),
            goals:Object.values(goals).map(({id,label,status})=>({id,label,status})),bindings:inputs.bindings,
            preReadings:hostReadings(inputs.pre,actor,'pre')};
        // A status-only floor may have no narrative after preprocessing and
        // still deliver a verified bound variable.
        const report=targetMessage?.text ? await evaluate(payload,false) : {effects:[], facts:[], stages:[]};
        if (!active() || createTurnId(index,host.chat()[index]) !== turnId
            || !matchesSources(inputSources(host,actor,turnId,false), inputs)) break;
        const externalValues=[...payload.preReadings,...hostReadings(inputs.end,actor,'end')];
        // A context inference can outlive this turn. Never keep it when the
        // supporting earlier floor was changed while its request was in flight.
        const basis = contextRows.find(row => row.turnId === report.relationshipContext?.basisSource);
        if (basis && (!host.chat()[basis.messageIndex] || createTurnId(basis.messageIndex,host.chat()[basis.messageIndex]) !== basis.turnId)) {
            report.relationshipContext = null;
        }
        if (await commit(report,{playerKey:player.key,turnId,order:index,bodyText:targetMessage?.text || '',
            actorName:actor.characterName,playerName:player.name,playerAliases:player.aliases,messageName:targetMessage?.name,directPair,
            bindings:inputs.bindings,externalValues,authorityFields:prev.fields,personalitySources:payload.currentPersonality.speedSources,profileFields:inputs.profileFields,backgroundTexts:relationshipBackground(payload),
            contextRows,
            reservedEvidenceIds:(inputs.worldInfo.entries || []).flatMap(w => [w.entryId,w.uid,w.title])},index)) result.observed=true;
    }
    if (refreshBaseline && !observationTurnId && active()) {
        const end = lastVisible(host.chat()), id = end >= 0 ? createTurnId(end, host.chat()[end]) : '';
        const inputs = inputSources(host, actor, id, true);
        if (!firstRun || !matchesSources(view(), inputs)) {
            await baseline(inputs, indexOfTurn(view().cutoffTurnId), end, true, true);
        }
    }
    return result;
}
