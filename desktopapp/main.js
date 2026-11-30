const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, session, shell } = require('electron');
const { writeFile } = require('node:fs/promises');
const path = require('node:path');
const { appOrigin, apiOrigin, websiteOrigin, scheme, isAppUrl } = require('./settings');
const { createHandler, upstreamPath } = require('./protocol');

const renderer = path.join(__dirname, 'renderer');
const { supabaseOrigin } = require('./renderer/desktop-runtime.json');
const startup = `${appOrigin}/desktop/startup`;
const title = 'MR99 Commercial Stall Management System';
let mainWindow;
let connection;

protocol.registerSchemesAsPrivileged([{ scheme, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);

function documentLink(value) {
    try {
        const url = new URL(value);
        if (url.protocol !== 'https:' || url.username || url.password) return false;
        return (url.origin === apiOrigin && url.pathname.startsWith('/uploads/')) ||
            (url.origin === supabaseOrigin && url.pathname.startsWith('/storage/v1/object/')) || url.origin === websiteOrigin;
    } catch { return false; }
}

function trusted(event) {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame || !isAppUrl(event.senderFrame?.url)) {
        throw new Error('The request did not come from MR99.');
    }
    return new URL(event.senderFrame.url);
}

function setupIpc() {
    ipcMain.handle('mr99:retry', async event => {
        if (trusted(event).pathname !== '/desktop/startup') throw new Error('Invalid connection request.');
        connection ||= (async () => {
            const health = await fetch(`${apiOrigin}/health`, { signal: AbortSignal.timeout(18000), redirect: 'error' });
            if (!health.ok || (await health.json()).success !== true) throw new Error('MR99 server unavailable.');
            if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.getURL() === startup) {
                await mainWindow.loadURL(`${appOrigin}/login`);
            }
        })().finally(() => { connection = null; });
        return connection;
    });
}

function createWindow() {
    const win = new BrowserWindow({ title, width: 1380, height: 900, minWidth: 820, minHeight: 600, show: false,
        backgroundColor: '#f4f1ff', icon: path.join(__dirname, 'assets/mr99.ico'),
        webPreferences: { preload: path.join(__dirname, 'preload.js'), nodeIntegration: false, contextIsolation: true,
            sandbox: true, webSecurity: true, devTools: !app.isPackaged } });
    mainWindow = win;
    win.once('ready-to-show', () => win.show());
    win.on('closed', () => { mainWindow = null; });
    win.webContents.on('will-navigate', (event, url) => {
        if (isAppUrl(url)) return;
        event.preventDefault();
        if (documentLink(url)) void shell.openExternal(url).catch(() => {});
    });
    win.webContents.on('will-redirect', (event, url) => { if (!isAppUrl(url)) event.preventDefault(); });
    win.webContents.on('will-attach-webview', event => event.preventDefault());
    win.webContents.setWindowOpenHandler(({ url }) => {
        if (isAppUrl(url) && new URL(url).pathname.startsWith('/uploads/') && upstreamPath(new URL(url).pathname)) {
            win.webContents.downloadURL(url);
        } else if (documentLink(url)) void shell.openExternal(url).catch(() => {});
        return { action: 'deny' };
    });
    win.webContents.on('render-process-gone', () => {
        if (!win.isDestroyed()) void win.loadURL(startup).catch(() => {});
    });
    void win.loadURL(startup).catch(() => dialog.showErrorBox(title, 'MR99 could not load its packaged interface.'));
    return win;
}

function setupMenu() {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
        { label: 'File', submenu: [
            { label: 'Print current page', accelerator: 'Ctrl+P', click: () => {
                const contents = mainWindow?.webContents;
                if (contents && isAppUrl(contents.getURL())) contents.print({}, (success, reason) => {
                    if (!success && reason !== 'Print job canceled') dialog.showErrorBox('MR99 printing', 'The page could not be printed. Check your printer and try again.');
                });
            } },
            { label: 'Save current page as PDF', click: async () => {
                const win = mainWindow;
                if (!win || !isAppUrl(win.webContents.getURL())) return;
                try {
                    const result = await dialog.showSaveDialog(win, { defaultPath: 'MR99-report.pdf', filters: [{ name: 'PDF', extensions: ['pdf'] }] });
                    if (result.canceled || !result.filePath) return;
                    await writeFile(result.filePath, await win.webContents.printToPDF({ printBackground: true }));
                } catch {
                    dialog.showErrorBox('MR99 PDF export', 'The report could not be saved. Check the destination and try again.');
                }
            } },
            { label: 'Check connection again', click: () => { if (mainWindow) void mainWindow.loadURL(startup).catch(() => {}); } },
            { type: 'separator' }, { role: 'quit' }
        ] },
        { role: 'editMenu' },
        { label: 'Help', submenu: [{ label: 'About MR99', click: () => {
            void dialog.showMessageBox({ type: 'info', title, message: title, detail: `Version ${app.getVersion()}` });
        } }] }
    ]));
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
    app.on('second-instance', () => { if (mainWindow?.isMinimized()) mainWindow.restore(); mainWindow?.focus(); });
    app.whenReady().then(() => {
        app.setAppUserModelId('com.mr99.stallmanagement');
        protocol.handle(scheme, createHandler({ renderer, supabaseOrigin }));
        session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
        session.defaultSession.setPermissionCheckHandler(() => false);
        session.defaultSession.on('will-download', (event, item, contents) => {
            const url = item.getURL();
            if (contents !== mainWindow?.webContents || (!isAppUrl(url) && !url.startsWith(`blob:${appOrigin}/`))) {
                event.preventDefault();
                return;
            }
            item.once('done', (_event, state) => {
                if (state === 'interrupted') dialog.showErrorBox('MR99 download', 'The download was interrupted. Please try again.');
            });
        });
        setupIpc();
        setupMenu();
        createWindow();
    }).catch(() => { dialog.showErrorBox(title, 'MR99 could not start.'); app.quit(); });
    app.on('window-all-closed', () => app.quit());
}
