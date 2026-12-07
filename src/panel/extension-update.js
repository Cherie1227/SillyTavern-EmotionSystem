export function bindExtensionUpdate(root, { version, updater, reload }) {
    const label = root.querySelector('#emov2_update_version');
    const check = root.querySelector('#emov2_update_check');
    const install = root.querySelector('#emov2_update_install');
    const refresh = root.querySelector('#emov2_update_reload');
    const status = root.querySelector('#emov2_update_status');
    let state = 'idle';
    let pending = false;

    Promise.resolve(version).then(value => {
        if (value) label.textContent = `当前版本 v${value}`;
    });

    function render() {
        check.disabled = pending || state === 'updated';
        install.disabled = pending || state !== 'available';
        refresh.hidden = state !== 'updated';
    }

    async function run(action) {
        if (pending || state === 'updated' || (action === 'update' && state !== 'available')) return;
        pending = true;
        status.textContent = action === 'check' ? '正在检测更新…' : '正在下载更新…';
        render();
        try {
            state = await updater[action]();
            const messages = {
                available: '发现新版本，可以手动更新。',
                current: '已是最新版本。',
                updated: '更新已下载，刷新酒馆后生效。',
            };
            status.textContent = messages[state];
        } catch (error) {
            // A failed download may be retried. A failed check revokes its old result.
            if (action === 'check') state = 'idle';
            status.textContent = error.message;
        } finally {
            pending = false;
            render();
        }
    }

    check.addEventListener('click', () => { void run('check'); });
    install.addEventListener('click', () => { void run('update'); });
    refresh.addEventListener('click', () => { if (state === 'updated') reload(); });
    render();
}
