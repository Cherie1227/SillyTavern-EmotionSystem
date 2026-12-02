import { EMOTION_BY_ID, EMOTION_DEFINITIONS } from './constants.js';
import { emotionWeight } from './injection.js';
import { ensureChatState, round } from './state.js';
import { DESIRE_LABELS } from './desire.js';

const PAD_LABELS = Object.freeze({ P: '愉悦度', A: '唤醒度', D: '掌控感' });

export function buildPanelModel(rawState, selectedCharacterId = '', options = {}) {
    const state = ensureChatState(rawState);
    const characters = Object.values(state.characters)
        .map((character) => {
            const storedEmotions = Object.values(character.emotions);
            const activeDesires = Object.values(character.desires).filter((desire) => desire.status === 'active');
            const immediate = character.immediateEmotions || [];
            const drives = character.drives || [];
            return {
                characterId: character.characterId,
                characterName: character.characterName,
                characterKind: character.characterKind,
                profileSource: character.profileSource,
                trackingEnabled: character.trackingEnabled,
                activeCount: storedEmotions.filter((emotion) => emotion.value > 0 || emotion.pendingRelease).length,
                desireCount: activeDesires.length,
                immediateCount: immediate.length + drives.filter((drive) => drive.kind !== 'attraction').length,
                peak: Math.max(0, ...storedEmotions.map((emotion) => emotion.value),
                    ...immediate.map((emotion) => emotion.value), ...drives.map((drive) => drive.value),
                    ...activeDesires.flatMap((desire) => [desire.urgency, desire.frustration])),
                pendingRelease: storedEmotions.some((emotion) => emotion.pendingRelease),
            };
        })
        .sort((a, b) => Number(b.pendingRelease) - Number(a.pendingRelease) || b.peak - a.peak || a.characterName.localeCompare(b.characterName, 'zh-CN'));
    const selectedId = characters.some((item) => item.characterId === selectedCharacterId)
        ? selectedCharacterId
        : characters[0]?.characterId || '';
    if (!selectedId) return { characters, selectedCharacterId: '', selected: null };

    const character = state.characters[selectedId];
    const showAll = options.showAll === true;
    const emotions = EMOTION_DEFINITIONS.map((definition, index) => {
        const stored = character.emotions[definition.id];
        return {
            id: definition.id,
            label: definition.label,
            group: definition.group,
            criticalType: definition.criticalType,
            value: round(stored?.value || 0),
            weight: emotionWeight(stored?.value || 0),
            cause: stored?.cause || '',
            roots: (stored?.roots || []).filter((root) => root.value > 0 || root.pendingRelease),
            unresolvedFloor: stored?.unresolvedFloor || 0,
            pendingRelease: Boolean(stored?.pendingRelease),
            aftershock: Boolean(stored?.aftershock),
            catalogIndex: index,
        };
    }).filter((emotion) => showAll || emotion.value > 0 || emotion.pendingRelease)
        .sort((a, b) => Number(b.pendingRelease) - Number(a.pendingRelease) || b.value - a.value || a.catalogIndex - b.catalogIndex);
    const immediateEmotions = (character.immediateEmotions || [])
        .filter((emotion) => emotion.value > 0)
        .map((emotion) => ({ ...emotion, value: round(emotion.value), label: EMOTION_BY_ID[emotion.emotionId].label }))
        .sort((a, b) => b.value - a.value);
    const drives = (character.drives || []).filter((drive) => drive.value > 0)
        .map((drive) => ({ ...drive, value: round(drive.value) })).sort((a, b) => b.value - a.value);
    const desires = Object.values(character.desires).map((desire) => ({
        id: desire.id,
        label: desire.label,
        target: desire.target,
        rootId: desire.rootId,
        domains: desire.domains || [],
        domainLabels: (desire.domains || []).map((domain) => DESIRE_LABELS.domain[domain]),
        polarity: desire.polarity,
        polarityLabel: DESIRE_LABELS.polarity[desire.polarity],
        direction: desire.direction,
        directionLabel: DESIRE_LABELS.direction[desire.direction],
        strength: round(desire.strength),
        urgency: round(desire.urgency),
        urgencyCue: desire.urgencyCue,
        frustration: round(desire.frustration),
        status: desire.status,
        statusLabel: DESIRE_LABELS.status[desire.status],
        successCriteria: desire.successCriteria,
        lastOutcome: desire.lastOutcome || '',
        cause: desire.cause,
        lastChangedTurn: desire.lastChangedTurn,
    })).sort((a, b) => Number(a.status !== 'active') - Number(b.status !== 'active')
        || Number(b.lastChangedTurn === character.lastChangedTurn) - Number(a.lastChangedTurn === character.lastChangedTurn)
        || Math.max(b.urgency, b.frustration) - Math.max(a.urgency, a.frustration)
        || b.strength - a.strength);
    const recentEvents = state.eventLog
        .filter((event) => event.characterId === selectedId)
        .slice(-8)
        .reverse()
        .map((event) => ({
            eventId: event.eventId,
            turnId: event.turnId,
            appliedAt: event.appliedAt || '',
            storyTimeAdvanceMinutes: event.storyTimeAdvanceMinutes || 0,
            changes: Array.isArray(event.changes) ? event.changes.map((change) => ({
                emotionId: change.emotionId,
                rootId: change.rootId || '',
                label: change.label || character.emotions[change.emotionId]?.label || change.emotionId,
                before: round(change.before || 0),
                after: round(change.after || 0),
                delta: round(change.delta || 0),
                cause: change.cause || '',
                type: change.type || 'emotion',
            })) : [],
            desireChanges: Array.isArray(event.desireChanges) ? event.desireChanges.map((change) => ({
                desireId: change.desireId,
                label: change.label || character.desires[change.desireId]?.label || change.desireId,
                field: change.field,
                fieldLabel: DESIRE_LABELS.field[change.field] || change.field,
                before: change.field === 'status' ? DESIRE_LABELS.status[change.before] || '新建' : round(change.before || 0),
                after: change.field === 'status' ? DESIRE_LABELS.status[change.after] || change.after : round(change.after || 0),
                delta: change.field === 'status' ? null : round(change.delta || 0),
                cause: change.cause || '',
                eventTypes: Array.isArray(change.eventTypes) ? [...change.eventTypes] : [],
            })) : [],
            emotionIds: Array.isArray(event.emotionIds) ? [...event.emotionIds] : [],
            releaseIds: Array.isArray(event.releaseIds) ? [...event.releaseIds] : [],
            desireIds: Array.isArray(event.desireIds) ? [...event.desireIds] : [],
            stressDelta: event.stressDelta || 0,
            fatigueDelta: event.fatigueDelta || 0,
        }));

    return {
        characters,
        selectedCharacterId: selectedId,
        selected: {
            characterId: character.characterId,
            characterName: character.characterName,
            characterKind: character.characterKind,
            profile: character.profile,
            profileSource: character.profileSource,
            trackingEnabled: character.trackingEnabled,
            lastChangedTurn: character.lastChangedTurn,
            pad: ['P', 'A', 'D'].map((axis) => ({
                axis,
                label: PAD_LABELS[axis],
                value: round(character.pad[axis]),
            })),
            stress: round(character.stress),
            fatigue: round(character.fatigue),
            energy: round(100 - character.fatigue),
            emotions,
            immediateEmotions,
            impulses: drives.filter((drive) => drive.kind === 'impulse'),
            intimateDrives: drives.filter((drive) => drive.kind === 'sexualUrge' || drive.kind === 'attraction'),
            activeEmotionCount: emotions.filter((emotion) => emotion.value > 0 || emotion.pendingRelease).length,
            desires,
            activeDesireCount: desires.filter((desire) => desire.status === 'active').length,
            recentEvents,
        },
    };
}
