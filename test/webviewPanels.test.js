const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const fake = require('./helpers/fakeVscode.js').install();
fake.ViewColumn = { Active: -1, Beside: -2 };
fake.Uri = { file: (fsPath) => ({ fsPath }) };

// Each created webview panel records its posts and lets the test send messages.
const panels = [];
fake.window.createWebviewPanel = () => {
    const panel = {
        title: '',
        viewColumn: 1,
        posts: [],
        receive: () => {},
        webview: {
            html: '',
            cspSource: 'vscode-resource:',
            asWebviewUri: (uri) => ({ toString: () => `vscode-resource:${uri.fsPath}` }),
            postMessage(message) { panel.posts.push(message); return Promise.resolve(true); },
            onDidReceiveMessage(listener) { panel.receive = listener; },
        },
        onDidDispose() {},
        reveal() {},
        dispose() {},
    };
    panels.push(panel);
    return panel;
};

const { DataPanel } = require('../out/dataPanel.js');
const { GraphPanel } = require('../out/graphPanel.js');
const { PlotHistoryStore } = require('../out/plotHistoryStore.js');

function tempDir(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stata-webview-test-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

const png = (byte) => Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(128, byte),
    Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]),
]);

test('the Data Viewer does not resend the payload its page already rendered', (t) => {
    const dir = tempDir(t);
    const csv = path.join(dir, 'a.csv');
    fs.writeFileSync(csv, 'make,price\nAMC,4099\n');
    const viewer = new DataPanel();
    t.after(() => viewer.dispose());

    viewer.show(csv, 1);
    const panel = panels.at(-1);
    assert.match(panel.webview.html, /AMC/);
    panel.receive({ type: 'ready' });
    assert.deepEqual(panel.posts, []);

    fs.writeFileSync(csv, 'make,price\nBuick,4816\n');
    viewer.show(csv, 1);
    assert.equal(panel.posts.length, 1);
    assert.deepEqual(panel.posts[0].rows, [['Buick', '4816']]);
});

test('the Data Viewer sends a payload that arrived before its page was ready', (t) => {
    const dir = tempDir(t);
    const csv = path.join(dir, 'a.csv');
    fs.writeFileSync(csv, 'make\nAMC\n');
    const viewer = new DataPanel();
    t.after(() => viewer.dispose());

    viewer.show(csv, 1);
    const panel = panels.at(-1);
    fs.writeFileSync(csv, 'make\nBuick\n');
    viewer.show(csv, 1);
    assert.deepEqual(panel.posts, [], 'nothing is posted before ready');
    panel.receive({ type: 'ready' });
    assert.equal(panel.posts.length, 1);
    assert.deepEqual(panel.posts[0].rows, [['Buick']]);
});

test('the Plots panel resends on ready only when the plots changed after its page was built', (t) => {
    const dir = tempDir(t);
    const store = new PlotHistoryStore();
    const plots = new GraphPanel(dir, store);
    t.after(() => plots.dispose());
    const source = path.join(dir, '_graph.png');

    fs.writeFileSync(source, png(0x11));
    plots.show(source);
    const first = panels.at(-1);
    first.receive({ type: 'ready' });
    assert.deepEqual(first.posts, []);

    plots.dispose();
    const again = new GraphPanel(dir, store);
    t.after(() => again.dispose());
    again.showByIndex(0);
    const second = panels.at(-1);
    fs.writeFileSync(source, png(0x22));
    store.ingest(source); // a new plot before the page is ready
    assert.deepEqual(second.posts, []);
    second.receive({ type: 'ready' });
    assert.deepEqual(second.posts.map((p) => [p.type, p.index, p.total]), [['plot', 1, 2]]);
});

test('a plot whose image file is gone keeps its place in the history instead of showing No plots', (t) => {
    const dir = tempDir(t);
    const store = new PlotHistoryStore();
    const plots = new GraphPanel(dir, store);
    t.after(() => plots.dispose());
    const source = path.join(dir, '_graph.png');
    for (const byte of [0x11, 0x22, 0x33]) {
        fs.writeFileSync(source, png(byte));
        store.ingest(source);
    }
    plots.showByIndex(2);
    const panel = panels.at(-1);
    panel.receive({ type: 'ready' });

    fs.rmSync(store.getPlots()[2].historyPath);
    store.deleteAt(0);
    const last = panel.posts.at(-1);
    assert.deepEqual([last.type, last.src, last.index, last.total, last.hasPrev], ['plot', '', 1, 2, true]);
    assert.equal(panel.title, 'Plots (2 / 2)');
});
