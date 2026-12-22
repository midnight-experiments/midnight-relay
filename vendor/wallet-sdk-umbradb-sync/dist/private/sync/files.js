/**
 * The public files as the wallet keeps them (`docs/private-sync/common/public-files.md`): each file's tail read from
 * the bytes held, the copy checked against the answer's `ETag` when it is held from byte 0, and what the wallet does
 * with a read it cannot keep. The files of a module are read at the same time (FR-017): with no manifest to pin them,
 * each is read on its own.
 */
import { etagOfBytes } from '../lib/etag.js';
import { FileShrank } from '../net/http.js';
import { appended, manifestOfHeight } from './common.js';
/** A copy held from byte 0 whose `etag`, computed again with the bytes a read brought, is not the answer's `ETag`. */
export class EtagMismatch extends Error {
    name = 'EtagMismatch';
    file;
    computed;
    given;
    /** The server's height the answer carried (`X-Umbra-Height`). */
    height;
    constructor(file, computed, given, height) {
        super(`file/${file} as held, with the bytes read, has the etag ${computed}, not ${given ?? '(none)'}`);
        this.file = file;
        this.computed = computed;
        this.given = given;
        this.height = height;
    }
}
/** Whether a read failed because the copy is not the server's file: the manifest settles what happened. */
export const notTheFile = (error) => error instanceof EtagMismatch || error instanceof FileShrank;
/**
 * Whether a file's `etag` can be computed: the wallet knows its chain and era (a first update learns them from its
 * manifest).
 */
export const knowsContext = (context) => context.genesis !== '' && context.era >= 0;
/**
 * Reads a file's missing bytes as of the target height T (`GET /<module>/<T>/file/<name>`, `Range: bytes=<held>-`), and
 * for a copy held from byte 0 computes its `etag` again over the copy with the new bytes, against T's `ETag`: a
 * difference throws {@link EtagMismatch}, a file shorter than the copy {@link FileShrank}, and nothing is returned to
 * append. A copy held from a date's pointer cannot be checked; a first update's are checked against its manifest.
 */
export async function readFile(ctx, held, context, height, onWait) {
    const tail = await ctx.client.tail(held.name, held.offset + held.bytes.length, {
        align: held.align,
        height,
        ...(ctx.options.heightAheadMs === undefined ? {} : { waitMs: ctx.options.heightAheadMs }),
        ...(onWait === undefined ? {} : { onWait }),
    });
    const bytes = appended(held.bytes, tail.bytes);
    let checked = false;
    // A first update knows no genesis yet: its files are checked against its manifest's etags, once it has one.
    if (held.offset === 0 && tail.reachedEnd && knowsContext(context)) {
        const mine = await etagOfBytes(context, bytes);
        if (mine !== tail.etag)
            throw new EtagMismatch(held.name, mine, tail.etag, tail.height);
        checked = true;
    }
    return {
        bytes,
        added: tail.bytes.length,
        checked,
        height: tail.height,
        etag: tail.reachedEnd ? tail.etag : undefined,
    };
}
/**
 * Checks the files held from byte 0 against the `etag`s of a manifest they are aligned with (each holds exactly its
 * count): `files` maps a name to its bytes. Returns the names checked; throws {@link EtagMismatch} for the first that
 * differs.
 */
export async function checkAgainst(manifest, context, files) {
    const checked = [];
    for (const [name, bytes] of Object.entries(files)) {
        const entry = manifest.names[name];
        if (bytes === undefined || entry === undefined)
            continue;
        const mine = await etagOfBytes(context(name), bytes);
        if (mine !== entry.etag)
            throw new EtagMismatch(name, mine, `the etag of the manifest of height ${manifest.height}, ${entry.etag}`, manifest.height);
        checked.push(name);
    }
    return checked;
}
/**
 * Reads a module's files at the same time and keeps each read that passed. A file whose read was not the file held
 * ({@link notTheFile}) is settled after the others: the wallet reads the manifest of the target height (or of the height
 * that answer carried), and `checkManifest` throws a `Restart` for another chain or ledger era; otherwise the file is
 * read again from where the copy begins and checked again, and a second failure is an error. Any other failure is
 * thrown once every read has ended.
 */
export async function readFiles(ctx, tasks, checkManifest, target) {
    const out = { added: new Map(), checked: [], again: [], height: undefined };
    const keep = (name, read) => {
        if (typeof read === 'number')
            out.added.set(name, read);
        else {
            out.added.set(name, read.added);
            if (read.checked)
                out.checked.push(name);
            if (read.height !== undefined)
                out.height = Math.max(out.height ?? 0, read.height);
        }
    };
    const results = await Promise.allSettled(tasks.map((t) => t.read()));
    const failed = [];
    results.forEach((result, i) => {
        if (result.status === 'fulfilled')
            keep(tasks[i].name, result.value);
        else
            failed.push({ task: tasks[i], error: result.reason });
    });
    if (failed.length === 0)
        return out;
    const other = failed.find((f) => !notTheFile(f.error));
    if (other !== undefined)
        throw other.error;
    const height = target ?? Math.max(...failed.map((f) => f.error.height ?? 0), out.height ?? 0);
    if (height === 0)
        throw new Error(`${failed[0].error.message}, and the server gave no height to read its manifest at`);
    ctx.log(`${failed.map((f) => f.error.message).join('; ')}: nothing of it kept, reading the manifest of height ${height}`);
    checkManifest(await manifestOfHeight(ctx, height, () => undefined));
    for (const { task } of failed) {
        try {
            keep(task.name, await task.again());
            out.again.push(task.name);
        }
        catch (error) {
            if (notTheFile(error))
                throw new Error(`file/${task.name} read again from where the copy begins is still not the file its ETag names: ${error.message}`);
            throw error;
        }
    }
    return out;
}
