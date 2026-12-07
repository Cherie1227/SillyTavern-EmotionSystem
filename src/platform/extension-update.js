const invalidResponse = '酒馆返回的更新信息不完整，请重试。';

function installFolder(moduleDir) {
    try {
        const path = new URL(moduleDir).pathname;
        const match = path.match(/\/scripts\/extensions\/third-party\/([^/]+)\/?$/);
        const name = match && decodeURIComponent(match[1]);
        if (name && !/[\\/]/.test(name)) return name;
    } catch {
        // A standalone preview has no SillyTavern installation to update.
    }
    throw new Error('请在酒馆中打开已安装扩展的看板。');
}

export function createExtensionUpdater({ moduleDir, getRequestHeaders, fetchImpl = fetch }) {
    let inspected;

    async function request(endpoint, install) {
        const options = install
            ? { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(install) }
            : { cache: 'no-store' };
        let response;
        try {
            response = await fetchImpl('/api/extensions/' + endpoint, options);
        } catch {
            throw new Error('与酒馆的连接中断，请重新检测更新。');
        }
        if (!response.ok) {
            if (response.status === 401) throw new Error('请重新登录酒馆。');
            if (response.status === 403) {
                throw new Error(endpoint === 'update' && install.global
                    ? '酒馆拒绝更新，请确认当前账号具有全局扩展管理权限。'
                    : '酒馆拒绝了请求，请刷新页面并检查登录状态。');
            }
            if (response.status === 404) throw new Error('酒馆未找到扩展或更新接口。');
            throw new Error('酒馆未完成请求，请检查酒馆到扩展仓库的连接后重试。');
        }
        try {
            return await response.json();
        } catch {
            throw new Error(invalidResponse);
        }
    }

    async function run(endpoint) {
        const extensionName = installFolder(moduleDir);
        const records = await request('discover');
        if (!Array.isArray(records)) throw new Error(invalidResponse);
        const matches = records.filter(row => row?.name === 'third-party/' + extensionName);
        if (matches.length !== 1 || !['local', 'global'].includes(matches[0].type)) {
            throw new Error('酒馆未能确认此扩展的安装位置。');
        }
        const install = { extensionName, global: matches[0].type === 'global' };
        if (inspected && inspected.global !== install.global) {
            throw new Error('扩展的安装位置已改变，请刷新酒馆后重新检测。');
        }
        const data = await request(endpoint, install);
        if (typeof data?.isUpToDate !== 'boolean') throw new Error(invalidResponse);

        if (endpoint === 'version') {
            if (data.currentCommitHash === '' && data.remoteUrl === '') {
                throw new Error('此安装缺少 Git 记录，请通过酒馆扩展管理安装仓库版本。');
            }
            if (!data.currentCommitHash || typeof data.currentCommitHash !== 'string') throw new Error(invalidResponse);
            if (inspected && inspected.commit !== data.currentCommitHash) return 'updated';
            inspected = { global: install.global, commit: data.currentCommitHash };
            return data.isUpToDate ? 'current' : 'available';
        }
        // /update reports the status before pulling. Another tab, or an earlier
        // request whose reply was lost, may already have completed the pull.
        if (!data.isUpToDate) return 'updated';
        if (!data.shortCommitHash || typeof data.shortCommitHash !== 'string') throw new Error(invalidResponse);
        if (inspected && !inspected.commit.startsWith(data.shortCommitHash)) return 'updated';
        return 'current';
    }

    return { check: () => run('version'), update: () => run('update') };
}
