import { EMOTION_DEFINITIONS } from './constants.js';
import { emotionWeight } from './injection.js';
import { ensureChatState, round } from './state.js';

const PAD_LABELS = Object.freeze({ P: '愉悦度', A: '唤醒度', D: '掌控感' });

export function buildPanelModel(rawState, selectedCharacterId = '', options = {}) {
    const state = ensureChatState(rawState);
    const characters = Object.values(state.characters)
        .map((character) => {
            const storedEmotions = Object.values(character.emotions);
            return {
                characterId: character.characterId,
                characterName: character.characterName,
                characterKind: character.characterKind,
                activeCount: storedEmotions.filter((emotion) => emotion.value > 0 || emotion.pendingRelease).length,
                peak: Math.max(0, ...storedEmotions.map((emotion) => emotion.value)),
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
            unresolvedFloor: stored?.unresolvedFloor || 0,
            pendingRelease: Boolean(stored?.pendingRelease),
            aftershock: Boolean(stored?.aftershock),
            catalogIndex: index,
        };
    }).filter((emotion) => showAll || emotion.value > 0 || emotion.pendingRelease)
        .sort((a, b) => Number(b.pendingRelease) - Number(a.pendingRelease) || b.value - a.value || a.catalogIndex - b.catalogIndex);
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
                label: change.label || character.emotions[change.emotionId]?.label || change.emotionId,
                before: round(change.before || 0),
                after: round(change.after || 0),
                delta: round(change.delta || 0),
                cause: change.cause || '',
                type: change.type || 'emotion',
            })) : [],
            emotionIds: Array.isArray(event.emotionIds) ? [...event.emotionIds] : [],
            releaseIds: Array.isArray(event.releaseIds) ? [...event.releaseIds] : [],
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
            activeEmotionCount: emotions.filter((emotion) => emotion.value > 0 || emotion.pendingRelease).length,
            recentEvents,
        },
    };
}
