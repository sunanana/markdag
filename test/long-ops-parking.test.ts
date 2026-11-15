// 長い操作の列の区切りで撮る前の確かめ: マウスが置き場所にあれば動かさない。
// 違えば置き場所へ動かし直して見直し、決めた回数を超えても違えば乱れの理由を返す。
// Safari は使わず、マウスの位置を答える関数を、動かした回数ごとの値の列に差し替えて確かめる
import { describe, expect, it } from 'vitest';
import { atPoint, ensureParked, PARKING_RETRY, type ParkingProbe } from '../e2e-safari/long-ops';

const PARKING = { x: 3400, y: 1300 };
const ON_EDGE = { x: 523, y: 199 };

// mice[n] は n 回動かし直したあとの値 (列が尽きたら最後の値のまま)
function fakeProbe(mice: Array<{ x: number; y: number }>) {
    const calls = { moves: 0, waits: [] as number[] };
    const at = <T>(list: T[]): T => list[Math.min(calls.moves, list.length - 1)]!;
    const probe: ParkingProbe = {
        mouse: () => at(mice),
        move: () => {
            calls.moves += 1;
        },
        wait: async (ms) => {
            calls.waits.push(ms);
        },
    };
    return { probe, calls };
}

describe('区切りで撮る前のマウスの置き場所', () => {
    it('置き場所にあれば、動かさずに通す', async () => {
        const { probe, calls } = fakeProbe([PARKING]);
        expect(await ensureParked(probe, PARKING)).toEqual({ retries: 0, reason: null });
        expect(calls.moves).toBe(0);
        expect(calls.waits).toEqual([]);
    });

    it('置き場所になければ動かし直し、置き場所に来たら通す', async () => {
        const { probe, calls } = fakeProbe([ON_EDGE, PARKING]);
        expect(await ensureParked(probe, PARKING)).toEqual({ retries: 1, reason: null });
        expect(calls.moves).toBe(1);
        expect(calls.waits).toEqual([PARKING_RETRY.waitMs]);
    });

    it('2 回動かし直しても置き場所に来なければ、今の位置を書いた乱れの理由を返す', async () => {
        const { probe, calls } = fakeProbe([ON_EDGE]);
        expect(await ensureParked(probe, PARKING)).toEqual({ retries: 2, reason: 'マウスが置き場所 (3400,1300) へ動かなかった (今 523,199、動かし直し 2 回)' });
        expect(calls.moves).toBe(PARKING_RETRY.retries);
        expect(calls.waits).toEqual([300, 300]);
    });

    it('動かし直しの回数を 0 にすると、違っていても動かさずに理由を返す', async () => {
        const { probe, calls } = fakeProbe([ON_EDGE, PARKING]);
        expect(await ensureParked(probe, PARKING, { retries: 0, waitMs: 300 })).toEqual({ retries: 0, reason: 'マウスが置き場所 (3400,1300) へ動かなかった (今 523,199、動かし直し 0 回)' });
        expect(calls.moves).toBe(0);
    });

    it('位置は四捨五入した整数で比べる (送った終点とマウスの位置の比べと同じ)', () => {
        expect(atPoint({ x: 3400.4, y: 1299.6 }, PARKING)).toBe(true);
        expect(atPoint({ x: 3401, y: 1300 }, PARKING)).toBe(false);
        expect(atPoint({ x: 3400, y: 1301 }, PARKING)).toBe(false);
    });
});
