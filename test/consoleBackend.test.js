const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

// A ConsoleBackend whose spawned Stata is a fake process.
function fakeConsole() {
    const proc = new EventEmitter();
    proc.stdin = new PassThrough();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    const input = [];
    const kills = [];
    proc.stdin.on('data', (chunk) => input.push(chunk.toString()));
    proc.kill = (signal) => { kills.push(signal); return true; };
    const modulePath = require.resolve('../out/stataProcess.js');
    delete require.cache[modulePath];
    const originalLoad = Module._load;
    Module._load = function (request, parent, isMain) {
        if (request === 'child_process') {
            return { spawn: () => proc };
        }
        return originalLoad.call(this, request, parent, isMain);
    };
    let ConsoleBackend;
    try {
        ConsoleBackend = require(modulePath).ConsoleBackend;
    } finally {
        Module._load = originalLoad;
        delete require.cache[modulePath];
    }
    const backend = new ConsoleBackend('/usr/local/bin/stata-mp');
    backend.start('/tmp');
    return { backend, proc, input, kills };
}

test('dispose lets Stata exit, clear and kills it only if it is still running two seconds later', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const hung = fakeConsole();
    hung.backend.dispose();
    assert.deepEqual(hung.input, ['exit, clear\n']);
    assert.deepEqual(hung.kills, []);
    assert.equal(hung.backend.isRunning(), false);
    t.mock.timers.tick(2000);
    assert.deepEqual(hung.kills, ['SIGKILL']);

    const quick = fakeConsole();
    quick.backend.dispose();
    quick.proc.emit('exit', 0);
    t.mock.timers.tick(2000);
    assert.deepEqual(quick.kills, []);
});

test('events after dispose reach no one, and a late process error does not throw', () => {
    const { backend, proc } = fakeConsole();
    const events = [];
    backend.on('output', (text) => events.push(text));
    backend.on('error', (err) => events.push(err.message));
    backend.dispose();
    proc.stdout.write('late output\n');
    assert.doesNotThrow(() => proc.emit('error', new Error('late spawn error')));
    assert.deepEqual(events, []);
    backend.dispose(); // a second dispose is harmless
});
