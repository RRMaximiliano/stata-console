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

test('dispose kills a Stata that is still running commands, so queued commands never run', async () => {
    const busy = fakeConsole();
    busy.backend.execute(['bootstrap, reps(1000): regress price mpg']);
    busy.backend.dispose();
    assert.deepEqual(busy.kills, ['SIGKILL']);
    assert.ok(!busy.input.join('').includes('exit, clear'));

    const idle = fakeConsole();
    idle.backend.execute(['display 1']);
    idle.proc.stdout.write('__VSC_DONE__ 1\n');
    await new Promise(setImmediate);
    idle.backend.dispose();
    assert.deepEqual(idle.kills, []);
    assert.equal(idle.input.at(-1), 'exit, clear\n');
});

test('a Stata asked to exit is killed if the extension host exits first', () => {
    const before = process.listenerCount('exit');
    const { backend, proc } = fakeConsole();
    backend.dispose();
    assert.equal(process.listenerCount('exit'), before + 1);
    proc.emit('exit', 0);
    assert.equal(process.listenerCount('exit'), before);
});
