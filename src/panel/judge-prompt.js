import { defaultJudgeSystemMessages } from '../judge/request.js';

export function bindJudgePrompt(root, { getConfig, patchConfig }) {
    const section = root.querySelector('#emov2_judge_prompt');
    const input = section.querySelector('#emov2_judge_prompt_prefix');
    const save = section.querySelector('[data-prompt="save"]');
    const clear = section.querySelector('[data-prompt="clear"]');
    const status = section.querySelector('[data-prompt="status"]');
    const messages = defaultJudgeSystemMessages();
    section.querySelectorAll('[data-prompt="default"]').forEach((node, index) => {
        node.textContent = messages[index].content;
    });
    let saved;

    function buttons() {
        save.disabled = input.value === saved;
        clear.disabled = !input.value.length;
    }

    function hydrate() {
        const value = getConfig().judgePromptPrefix ?? '';
        if (saved !== value) {
            saved = value;
            input.value = value;
            status.textContent = '';
        }
        buttons();
    }

    input.addEventListener('input', () => {
        status.textContent = '';
        buttons();
    });
    clear.addEventListener('click', () => {
        input.value = '';
        status.textContent = saved ? '保存后恢复内置提示。' : '';
        buttons();
        input.focus();
    });
    save.addEventListener('click', () => {
        const value = input.value.trim() ? input.value : '';
        if (saved !== value) patchConfig({ judgePromptPrefix: value });
        saved = value;
        input.value = value;
        status.textContent = value ? '已保存。' : '已恢复内置提示。';
        buttons();
    });
    hydrate();
    return { hydrate };
}
