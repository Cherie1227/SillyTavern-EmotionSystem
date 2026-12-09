/*
 * 事件订阅
 *
 * 导入路径已按酒馆源码核对：event_types 与 eventSource 都在 scripts/events.js，
 * 不在 script.js。扩展位于 public/scripts/extensions/third-party/<name>/，
 * 因此往上四级即 public/。
 *
 * 一条查证结论直接影响这里的设计：
 *   「隐藏消息」没有事件。chats.js 的 hideChatMessageRange() 只改 message.is_system
 *   和 DOM 属性，不发任何 signal。所以隐藏只能靠轮次开始前主动比对锚点，
 *   不能指望收到通知。
 */

import { createRecallCapture } from './anima-recall.js';
import { st } from '../st.js';
import { invalidateAnalysis } from './context.js';

/** 哪些事件意味着"当前分析作废" */
const INVALIDATING = [
    'CHAT_CHANGED',
    'CHAT_LOADED',
    'CHAT_DELETED',
    'MESSAGE_DELETED',
    'MESSAGE_EDITED',
    'MESSAGE_SWIPED',
    'MESSAGE_SWIPE_DELETED',
    'MORE_MESSAGES_LOADED',
    'GENERATION_STARTED',
];

/**
 * 安装钩子。每个回调都在"失效锁已 +1"之后调用，
 * 于是回调里发起的异步请求天然带旧 session，回来时会被 guard 丢弃。
 *
 * @param {Record<string, Function>} handlers 键为 event_types 的键名
 * @returns {() => void} 卸载函数
 */
export function installEventHooks(handlers = {}) {
    const disposers = [];

    for (const [name, callback] of Object.entries(handlers)) {
        const eventName = st.eventTypes?.[name] ?? name;
        const wrapped = (...args) => {
            try {
                const silentGeneration = name === 'GENERATION_STARTED' && (args[0] === 'quiet' || args[2] === true);
                if (INVALIDATING.includes(name) && !silentGeneration) invalidateAnalysis();
                return Promise.resolve(callback(...args)).catch(error => {
                    console.error(`[情绪系统 v2] 事件 ${name} 处理失败`, error);
                });
            } catch (error) {
                console.error(`[情绪系统 v2] 事件 ${name} 处理失败`, error);
            }
        };
        st.eventSource?.on(eventName, wrapped);
        disposers.push(() => st.eventSource?.removeListener?.(eventName, wrapped));
    }

    return () => disposers.forEach((fn) => fn());
}

export function turnEventHandlers({ runtime, getContext, getConfig, getCurrentUserId, resetChat, onHistoryChanged, onGeneration, report }) {
    const recall = getCurrentUserId && createRecallCapture(getContext,getCurrentUserId);
    const reset = (...args) => { recall?.clear(); return resetChat(...args); };
    return {
        CHAT_CHANGED: reset,
        CHAT_LOADED: reset,
        CHAT_DELETED: reset,
        WORLD_INFO_ACTIVATED(entries) { recall?.activated(entries); },
        GENERATE_AFTER_COMBINE_PROMPTS({ prompt, dryRun } = {}) {
            if (getContext().mainApi !== 'openai') recall?.promptReady(prompt, dryRun);
        },
        CHAT_COMPLETION_PROMPT_READY({ chat, dryRun } = {}) { recall?.promptReady(chat, dryRun); },
        GENERATION_STOPPED() { recall?.clear(); },
        MESSAGE_EDITED: onHistoryChanged,
        MESSAGE_DELETED: onHistoryChanged,
        MESSAGE_SWIPED: onHistoryChanged,
        MESSAGE_SWIPE_DELETED: onHistoryChanged,
        MESSAGE_SENT: onHistoryChanged,
        MESSAGE_RECEIVED(index, type) {
            if (Number.isInteger(index) && index !== getContext().chat.length - 1) return;
            if (type === 'quiet' || type === 'impersonate') return;
            // The host unlocks the UI and emits GENERATION_ENDED before this on streamed replies.
            recall?.finish(Number.isInteger(index) ? index : getContext().chat.length - 1, type);
            if (['swipe', 'regenerate'].includes(type) && !getConfig().triggerOnRegenerate) return runtime.refresh();
            // The host waits for this event before painting the message. Join only after rendering.
            void runtime.run().catch(report);
        },
        CHARACTER_MESSAGE_RENDERED: () => runtime.pending(),
        async GENERATION_STARTED(type, options, dryRun) {
            if (dryRun) return;
            if (type === 'quiet') return recall?.quietStarted();
            recall?.clear();
            if (type !== 'impersonate' && getConfig().enabled !== false) await recall?.start(type, options?.signal);
            return onGeneration();
        },
    };
}
