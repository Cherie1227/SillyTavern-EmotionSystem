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

import { event_types, eventSource } from '../../../../scripts/events.js';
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
        const eventName = event_types[name] ?? name;
        const wrapped = (...args) => {
            if (INVALIDATING.includes(name)) invalidateAnalysis();
            try {
                callback(...args);
            } catch (error) {
                console.error(`[情绪系统 v2] 事件 ${name} 处理失败`, error);
            }
        };
        eventSource.on(eventName, wrapped);
        disposers.push(() => eventSource.removeListener?.(eventName, wrapped));
    }

    return () => disposers.forEach((fn) => fn());
}

/** 需要判定的三个入口，命名独立出来免得每次都拼字符串 */
export const JUDGE_ENTRY_EVENTS = ['MESSAGE_SENT', 'MESSAGE_RECEIVED', 'MESSAGE_SWIPED'];

/** 注入时机：拼装提示词之前，这时状态必须是已算完的 */
export const INJECT_EVENTS = ['GENERATE_BEFORE_COMBINE_PROMPTS'];

export { event_types, eventSource };
