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

import { createRecallCapture, rebindReplyRecall, recallReplySlot } from './anima-recall.js';
import { trackReplyFinalization } from './reply-finalization.js';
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

export function turnEventHandlers({ runtime, getContext, getConfig, getCurrentUserId, resetChat, onHistoryChanged, onGeneration,
    report, waitForRewrite }) {
    const recall = getCurrentUserId && createRecallCapture(getContext,getCurrentUserId);
    let finalizing;
    const stopWaiting = () => {
        finalizing?.controller.abort();
        finalizing = undefined;
    };
    const reset = (...args) => { stopWaiting(); recall?.clear(); return resetChat(...args); };
    const historyChanged = (...args) => { stopWaiting(); return onHistoryChanged(...args); };
    return {
        cancelPendingRewrite: stopWaiting,
        CHAT_CHANGED: reset,
        CHAT_LOADED: reset,
        CHAT_DELETED: reset,
        WORLD_INFO_ACTIVATED(entries) { recall?.activated(entries); },
        GENERATE_AFTER_COMBINE_PROMPTS({ prompt, dryRun } = {}) {
            if (getContext().mainApi !== 'openai') recall?.promptReady(prompt, dryRun);
        },
        CHAT_COMPLETION_PROMPT_READY({ chat, dryRun } = {}) { recall?.promptReady(chat, dryRun); },
        GENERATION_STOPPED() { stopWaiting(); recall?.clear(); },
        async MESSAGE_EDITED(index) {
            const ctx = getContext(), message = ctx.chat[index];
            stopWaiting();
            if (message && getCurrentUserId) {
                const slot = recallReplySlot(message);
                const player = await getCurrentUserId();
                if (getContext().chatMetadata === ctx.chatMetadata) rebindReplyRecall(ctx, message, index, slot, player);
            }
            return onHistoryChanged(index);
        },
        MESSAGE_DELETED: historyChanged,
        MESSAGE_SWIPED: historyChanged,
        MESSAGE_SWIPE_DELETED: historyChanged,
        MESSAGE_SENT: historyChanged,
        MESSAGE_RECEIVED(index, type) {
            const ctx = getContext();
            if (Number.isInteger(index) && index !== ctx.chat.length - 1) return;
            if (type === 'quiet' || type === 'impersonate') return;
            const floor = Number.isInteger(index) ? index : ctx.chat.length - 1;
            const message = ctx.chat[floor];
            if (!message || finalizing?.message === message) return;
            recall?.finish(floor, type);
            const config = getConfig();
            const auto = !(['swipe', 'regenerate'].includes(type) && !config.triggerOnRegenerate);
            stopWaiting();
            const controller = new AbortController();
            const waiting = config.enabled !== false && type !== 'first_message'
                && waitForRewrite?.({ chat: ctx.chat, message, index: floor, signal: controller.signal });
            if (waiting) {
                const slot = recallReplySlot(message);
                const { signal } = controller;
                const current = () => !signal.aborted && getContext().chatMetadata === ctx.chatMetadata
                    && getContext().chat.at(-1) === message && recallReplySlot(message) === slot;
                const ready = waiting.then(async matched => {
                    if (matched && current() && getCurrentUserId) {
                        const player = await getCurrentUserId();
                        if (current()) rebindReplyRecall(ctx, message, floor, slot, player);
                    }
                    return current();
                });
                const entry = trackReplyFinalization(message, ready);
                finalizing = { message, controller };
                void ready.then(valid => {
                    if (!valid || entry.claimed) return;
                    return auto ? runtime.run() : runtime.refresh();
                }).catch(report);
                return;
            }
            if (!auto) return runtime.refresh();
            // The host waits for this event before painting the message. Join only after rendering.
            void runtime.run(type === 'first_message' ? { firstMessage: true } : undefined).catch(report);
        },
        CHARACTER_MESSAGE_RENDERED: () => runtime.pending(),
        async GENERATION_STARTED(type, options, dryRun) {
            if (dryRun) return;
            if (type === 'quiet') return recall?.quietStarted();
            stopWaiting();
            recall?.clear();
            if (type !== 'impersonate' && getConfig().enabled !== false) await recall?.start(type, options?.signal);
            return onGeneration();
        },
    };
}
