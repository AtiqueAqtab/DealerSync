import {test, expect} from '@playwright/test';
import {createWorkspace} from '../src/features/reconciliation/resultState';
import type {ReconciliationDetailedResponse} from '../src/types/reconciliation';

const a = {lightspeedPartNumber: 'synthetic', shopifySku: 'synthetic'};
const b = {...a, shopifySku: 'other'};
const row = {...a, id: 'c5d4fa0e-91f3-4b12-a200-43a282c85508', isVerified: true,
    createdAt: '2026-04-01T13:00:00Z', updatedAt: '2026-04-01T13:00:00Z'};
const result = {} as ReconciliationDetailedResponse;

test('direct result replacement and repeated clears supersede a pending download', () => {
    const w = createWorkspace();
    w.setResult(result);
    const captured = w.read();
    expect(w.canDeliver(captured)).toBe(true);
    w.setResult({...result});
    expect(w.canDeliver(captured)).toBe(false);
    expect(w.read().result).not.toBe(captured.result);
    expect(w.read().version).toBe(captured.version + 1);
    w.setResult(result);
    expect(w.canDeliver(captured)).toBe(false);
    w.setResult(null);
    w.setResult(null);
    expect(w.read().version).toBe(captured.version + 4);
});

test('a second mapping attempt and duplicate completion cannot release a newer write', () => {
    const w = createWorkspace();
    w.setResult(result);
    const click = w.read();
    const done = w.beginChange(a)!;
    expect(w.canDeliver(click)).toBe(false);
    expect(w.beginChange(b)).toBeNull();
    done('rejected');
    expect(w.read().result).toBe(result);
    expect(w.canDeliver(click)).toBe(false);
    expect(w.canDeliver(w.read())).toBe(true);
    const other = w.beginChange(b)!;
    done('confirmed');
    expect(w.read().pending).toBe(true);
    other('confirmed');
    expect(w.read().result).toBeNull();
});

test('early list, unrelated success and stale upload cannot resolve an uncertain verification', () => {
    const w = createWorkspace();
    w.setResult(result);
    const finish = w.beginChange(row)!;
    const early = w.read().revision;
    finish('uncertain');
    w.observeMappings([row], early);
    w.beginChange(b)!('confirmed');
    w.observeMappings([{...row, isVerified: false}], w.read().revision);
    w.setResult(result);
    expect(w.read()).toMatchObject({result: null, uncertain: true});
    const before = w.read().version;
    w.observeMappings([row], w.read().revision);
    expect(w.read()).toMatchObject({result: null, uncertain: false, version: before});
});

test('absent reads and unrelated writes cannot clear a delayed creation', () => {
    const w = createWorkspace();
    const done = w.beginChange(a)!;
    done('uncertain');
    const old = w.read().revision;
    w.observeMappings([], old);
    w.observeMappings([], old);
    w.beginChange(b)!('confirmed');
    done('rejected');
    w.observeMappings([row], old);
    w.observeMappings([{...row, shopifySku: 'other'}], w.read().revision);
    expect(w.read().uncertain).toBe(true);
    w.observeMappings([row], w.read().revision);
    expect(w.read()).toMatchObject({uncertain: false, result: null});
});

test('malformed reads must leave an unresolved change intact', () => {
    const w = createWorkspace();
    w.beginChange(a)!('uncertain');
    w.observeMappings([{...row, id: 5} as unknown as typeof row], w.read().revision);
    expect(w.read().uncertain).toBe(true);
    w.observeMappings([{...row, isVerified: undefined} as unknown as typeof row], w.read().revision);
    expect(w.read().uncertain).toBe(true);
});

test('only a later exact read can resolve each pending change, never an absent or partial read', () => {
    const w = createWorkspace();
    const finish = w.beginChange(a)!;
    finish('uncertain');
    const revision = w.read().revision;
    const otherChange = {...b, lightspeedPartNumber:'second'};
    w.beginChange(otherChange)!('uncertain');
    const fresh = w.read().revision;
    const other = {...row, ...otherChange, id:'e085b6af-985c-4fa6-af85-3266ee048618'};
    w.observeMappings([row, other], revision);
    w.observeMappings([row], fresh);
    w.observeMappings([row], fresh);
    w.observeMappings([],fresh);
    w.observeMappings([other], fresh);
    finish('confirmed');
    expect(w.read()).toMatchObject({uncertain:true,result:null});
    w.observeMappings([row, other],fresh);
    expect(w.read()).toMatchObject({uncertain:false,result:null});
});

test('an inconsistent verification cannot substitute another part, SKU or verified row', () => {
    const w = createWorkspace();
    w.beginChange(row)!('uncertain');
    const fresh=w.read().revision;
    for (const other of [{...row,...b},{...row,lightspeedPartNumber:'alt'},
        {...row,id:'69deac70-bc88-4079-9efb-0b5734306509'}]) {
        w.observeMappings([other], fresh);
        expect(w.read().uncertain).toBe(true);
    }
    w.observeMappings([row],fresh);
    expect(w.read()).toMatchObject({uncertain:false,result:null});
});

test('loss of a dispatched write never allows a generic rejection to restore the old result', () => {
    const w = createWorkspace();
    w.setResult(result);
    const original = w.read();
    const settle = w.beginChange(a)!;
    settle('uncertain');
    const rejected = w.beginChange(b)!;
    rejected('rejected');
    settle('rejected');
    w.observeMappings([],w.read().revision);
    w.setResult(result);
    expect(w.canDeliver(original)).toBe(false);
    expect(w.read()).toMatchObject({uncertain:true,result:null});
});
