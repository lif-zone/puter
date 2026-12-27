import assert from 'node:assert/strict';
import test from 'node:test';
import { home, initialFiles, localServices } from './storage.js';

const docs = home + '/Documents';

// Model IndexedDB's isolated snapshots and commit only successful writes.
function fixture () {
    const data = { files: initialFiles(), kv: new Map() };
    return localServices(async (key, write, fn) => {
        const snapshot = structuredClone(data[key]);
        const result = fn(snapshot);
        if ( write ) data[key] = structuredClone(snapshot);
        return result;
    });
}

test('empty files survive, revisions prevent stale saves and renames preserve identity', async () => {
    const { fs } = fixture();
    const first = await fs.write(docs + '/a', '');
    assert.equal((await fs.read(first)).size, 0);
    const second = await fs.write(first.path, 'hello', { revision: first.revision });
    assert.equal(first.uid, second.uid);
    await assert.rejects(fs.write(first.path, 'old', { revision: first.revision }), { code: 'file_changed' });
    const renamed = await fs.rename({ uid: first.uid, new_name: 'b' });
    assert.equal(renamed.path, docs + '/b');
    assert.equal(await (await fs.read(first.uid)).text(), 'hello');
    assert.equal((await fs.stat({ path: docs, returnSize: true })).size, 5);
});

test('copy, trash and restore a tree without modifying the original', async () => {
    const { fs } = fixture();
    const folder = await fs.mkdir(docs + '/folder');
    const original = await fs.write(folder.path + '/nested/a', 'ok', { createMissingParents: true });
    const [{ copied }] = await fs.copy({ source: folder.uid, destination: docs, rename: true });
    assert.equal(copied.name, 'folder (1)');
    const child = await fs.stat(copied.path + '/nested/a');
    assert.notEqual(child.uid, original.uid);
    const trash = home + '/Trash';
    const { moved } = await fs.move({ source: copied.path, destination: trash, newName: copied.uid,
        newMetadata: { original_path: copied.path } });
    assert.equal(moved.metadata.original_path, copied.path);
    assert.equal((await fs.stat(child.uid)).path, moved.path + '/nested/a');
    await fs.move({ source: moved.uid, destination: docs, newName: copied.name });
    assert.equal(await (await fs.read(child.path)).text(), 'ok');
    await fs.delete({ paths: [copied.path] });
    assert.deepEqual((await fs.readdir(docs)).map(item => item.uid), [folder.uid]);
    assert.equal(await (await fs.read(original)).text(), 'ok');
});

test('invalid paths, recursive moves and protected folders leave files intact', async () => {
    const { fs } = fixture();
    const dir = await fs.mkdir(docs + '/work');
    await assert.rejects(fs.write('/other/file', 'x'), { code: 'invalid_path' });
    await assert.rejects(fs.write(docs + '/../file', 'x', { createMissingParents: true }), { code: 'invalid_path' });
    await assert.rejects(fs.rename({ uid: dir.uid, new_name: '../oops' }), { code: 'invalid_name' });
    await assert.rejects(fs.move({ source: dir.path, destination: dir.path + '/nested' }), { code: 'invalid_destination' });
    await assert.rejects(fs.delete({ paths: [dir.path, docs] }), { code: 'immutable' });
    assert.equal((await fs.stat(dir.uid)).path, dir.path);
});

test('uploads capture drag data synchronously, deduplicate and report results', async () => {
    const { fs } = fixture();
    const file = new File(['a'], 'note.txt');
    let available = true;
    let completed;
    const dropped = { getAsFile: () => available ? file : null };
    await fs.upload([dropped, dropped], docs, {
        init: () => { available = false; },
        success: items => { completed = items; },
    });
    assert.deepEqual(completed.map(item => item.name), ['note.txt', 'note (1).txt']);
    let code;
    await fs.upload([new File(['x'], 'temp'), file], docs, {
        dedupeName: false, error: err => { code = err.code; },
    });
    assert.equal(code, 'item_with_same_name_exists');
    assert.equal((await fs.readdir(docs)).length, 2);
});

test('dropped folders keep all batches under the deduplicated parent', async () => {
    const { fs } = fixture();
    await fs.mkdir(docs + '/dir');
    const batches = ['a', 'b'].map(name => [{ isFile: true, file: done => done(new File([name], name)) }]);
    const entry = { name: 'dir', isDirectory: true, createReader: () => ({
        readEntries: done => done(batches.shift() ?? []),
    }) };
    await fs.upload([{ webkitGetAsEntry: () => entry }], docs);
    assert.equal((await fs.readdir(docs + '/dir')).length, 0);
    assert.equal((await fs.readdir(docs + '/dir (1)')).length, 2);
});

test('local preferences are independent of file changes', async () => {
    const { fs, kv } = fixture();
    await kv.set({ key: 'prefs.hidden', value: true });
    await kv.incr('count');
    assert.equal(await kv.incr('count', 3), 4);
    await fs.write(docs + '/file', 'text');
    assert.deepEqual(await kv.list('prefs.*', true), [{ key: 'prefs.hidden', value: true }]);
    await kv.del('prefs.hidden');
    assert.equal(await kv.get('prefs.hidden'), null);
});

test('KV append preserves earlier entries and rejects incompatible values', async () => {
    const { kv } = fixture();
    assert.deepEqual(await kv.add('heads', [{ id: 'a' }]), [{ id: 'a' }]);
    assert.deepEqual(await kv.add('heads', [{ id: 'b' }]), [{ id: 'a' }, { id: 'b' }]);
    await kv.set('prefs', 'dark');
    await assert.rejects(kv.add('prefs', ['x']), { code: 'invalid_type' });
    assert.equal(await kv.get('prefs'), 'dark');
});
