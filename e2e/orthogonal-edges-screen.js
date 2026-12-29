// 操作をしてから測る受け入れの例のために、ページの中で使う部品 (e2e/acceptance-orthogonal-edges.spec.ts が入れる)。
// 動きの間のコマごとの線、選んだ線の濃さ、線の上の押す所、差分の線、線を引く途中の線、色を読む
window.orthogonalEdgesScreen = (function createOrthogonalEdgesScreen() {
    const tidy = (value) => Math.round(value * 10) / 10 || 0;
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    const LINES = 'path.mdag-edge, path.mdag-edge-trunk, .mdag-diff-line, .mdag-editor-link-layer path';
    // 斜めの線分か、角の丸 (6px) より大きな曲線があるか
    const isBent = (d, room = 6.5) => {
        let from = null;
        for (const [, command, rest] of d.matchAll(/([a-zA-Z])([^a-zA-Z]*)/g)) {
            const numbers = (rest.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g) ?? []).map(Number);
            const to = numbers.slice(-2);
            if (command === 'M' || from === null) from = to;
            else if (command === 'L') {
                for (let at = 0; at + 1 < numbers.length; at += 2) {
                    const next = numbers.slice(at, at + 2);
                    if (Math.abs(next[0] - from[0]) > 0.05 && Math.abs(next[1] - from[1]) > 0.05) return true;
                    from = next;
                }
            } else if (command === 'Q' || command === 'A') {
                if (Math.max(Math.abs(to[0] - from[0]), Math.abs(to[1] - from[1])) > room) return true;
                from = to;
            } else if (numbers.length > 0) return true;
        }
        return false;
    };
    const numbersOf = (d) => (d.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g) ?? []).map(Number);
    const endsOf = (d) => [numbersOf(d).slice(0, 2), numbersOf(d).slice(-2)];
    const settle = async () => {
        const started = performance.now();
        let [still, last] = [0, ''];
        while (performance.now() - started < 4000 && (still < 12 || performance.now() - started < 600)) {
            await frame();
            const now = [...document.querySelectorAll('#a :is(' + LINES + ', .mdag-node, .mdag-frame)')].map((element) => (element.getAttribute('d') ?? '') + (element.style.transform ?? '') + (element.getAttribute('width') ?? '')).join();
            still = now === last ? still + 1 : 0;
            last = now;
        }
    };
    let watched = [];
    let isWatching = false;
    // 動く間のコマを取る。線の端がノードから離れたコマも数える
    const watch = () => {
        watched = [];
        isWatching = true;
        const step = () => {
            if (!isWatching) return;
            const { view } = window.states.a.shown;
            const origin = view.getTransform();
            const stage = document.getElementById('a').getBoundingClientRect();
            const rects = [...view.nodeRects()].map(([id, { x, y, width, height }]) => [id, { x: (x - stage.x - origin.x) / origin.k, y: (y - stage.y - origin.y) / origin.k, width: width / origin.k, height: height / origin.k }]);
            watched.push({ rects: new Map(rects), lines: [...document.querySelectorAll('#a :is(path.mdag-edge, path.mdag-edge-trunk)')].map((path) => [path.dataset.key ?? '', path.getAttribute('d') ?? '']) });
            requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
    };
    const watchedFacts = () => {
        isWatching = false;
        const joined = watched.map(({ lines }) => lines.map((line) => line[1]).join());
        const lines = watched.flatMap(({ lines }) => lines.map((line) => line[1]));
        return {
            moved: joined.filter((text, at) => at > 0 && text !== joined[at - 1]).length,
            diagonal: new Set(lines.filter((d) => isBent(d))).size,
            empty: watched.filter(({ lines }) => lines.length === 0).length,
        };
    };

    // ---- 強調 ----
    const strengthOf = (path) => (path.style.opacity === '' ? 1 : Number(path.style.opacity));
    // 選んだ線の、角から離れた所が、濃く描いた線の上に全部あるか
    const selected = (root, facts) => {
        const paths = [...root.querySelectorAll('path.mdag-edge, path.mdag-edge-trunk')];
        const strong = paths.filter((path) => strengthOf(path) === 1);
        const lines = Object.entries(facts.points);
        const isStrong = ([x, y]) => strong.some((path) => path.isPointInStroke(new DOMPoint(x, y)));
        const covered = lines.filter(([key, points]) => {
            if (key.startsWith('tree')) return false;
            return points.slice(1).every((to, at) => {
                const from = points[at];
                const length = Math.abs(to[0] - from[0]) + Math.abs(to[1] - from[1]);
                const isLast = at === points.length - 2;
                // 矢印の三角の下には線を描かない
                const until = length - (isLast ? 14 : 8);
                for (let step = at === 0 ? 2 : 8; step < until; step += 4) {
                    const ratio = step / length;
                    if (!isStrong([from[0] + (to[0] - from[0]) * ratio, from[1] + (to[1] - from[1]) * ratio])) return false;
                }
                return true;
            });
        });
        const others = paths.filter((path) => strengthOf(path) !== 1).map((path) => String(strengthOf(path)));
        return {
            lines: covered.map(([key]) => key).sort(),
            faint: [...new Set(others)].sort(),
            has_mark: root.hasAttribute('data-edge-selected') || root.querySelector('[data-edge-selected]') !== null,
        };
    };
    // 線の上の、押す所。part は shared (2 本以上が重なる所) か own (行き先の手前)
    const pressPoint = (root, facts, view, { line, part }) => {
        const points = facts.points[line];
        const others = Object.entries(facts.points).filter(([key]) => key !== line).map(([, points]) => points);
        const isOn = ([x, y], points) => points.slice(1).some((to, at) => Math.min(points[at][0], to[0]) - 0.6 <= x && x <= Math.max(points[at][0], to[0]) + 0.6 && Math.min(points[at][1], to[1]) - 0.6 <= y && y <= Math.max(points[at][1], to[1]) + 0.6);
        const { x: left, y: top, k } = view.getTransform();
        const stage = root.getBoundingClientRect();
        const found = [];
        for (const [at, to] of points.slice(1).entries()) {
            const from = points[at];
            const length = Math.abs(to[0] - from[0]) + Math.abs(to[1] - from[1]);
            for (let step = 8; step < length - 8; step += 2) {
                const point = [from[0] + ((to[0] - from[0]) * step) / length, from[1] + ((to[1] - from[1]) * step) / length];
                const isShared = others.some((points) => isOn(point, points));
                const [x, y] = [stage.x + left + point[0] * k, stage.y + top + point[1] * k];
                const isPressable = document.elementFromPoint(x, y)?.classList.contains('mdag-edge-hit') ?? false;
                if (isShared === (part === 'shared') && isPressable) found.push({ x, y });
            }
        }
        return found[Math.floor(found.length / 2)] ?? null;
    };

    // ---- 差分 ----
    const diffLines = (root, facts) => {
        const ends = (d) => {
            const points = endsOf(d);
            const near = points.map(([x, y]) => {
                const all = Object.entries(facts.boxes).map(([name, box]) => [name, Math.hypot(Math.max(box.x - x, 0, x - box.x - box.width), Math.max(box.y - y, 0, y - box.y - box.height))]);
                return all.sort((a, b) => a[1] - b[1])[0];
            });
            return near.map(([name, distance]) => (distance <= 16 ? name : '-'));
        };
        return [...root.querySelectorAll('.mdag-diff-line')]
            .filter((path) => path.closest('defs') === null || path.id !== '')
            .map((path) => {
                const d = path.getAttribute('d') ?? '';
                const [from, to] = ends(d);
                return { mark: path.dataset.diff, role: path.dataset.line ?? null, from, to, diagonal: isBent(d) };
            })
            .filter((line, at, all) => all.findIndex((other) => JSON.stringify(other) === JSON.stringify(line)) === at)
            .sort((a, b) => (a.mark + a.from + a.to < b.mark + b.from + b.to ? -1 : 1));
    };

    // ---- 線を引く途中 ----
    const draft = (root, facts, view, target) => {
        const paths = [...root.querySelectorAll('.mdag-editor-link-layer path')].map((path) => path.getAttribute('d') ?? '').filter((d) => d !== '');
        const { x, y, k } = view.getTransform();
        if (paths.length === 0) return { lines: 0 };
        const box = facts.boxes[target];
        const places = paths.flatMap(endsOf).map(([left, top]) => [(left - x) / k, (top - y) / k]);
        // 行き先の側の端。書く向きは決まっていないので、近いほうを選ぶ
        const end = box && places.sort((a, b) => Math.hypot(a[0] - box.x, a[1] - box.y - box.height / 2) - Math.hypot(b[0] - box.x, b[1] - box.y - box.height / 2))[0];
        return { lines: paths.length, diagonal: paths.filter((d) => isBent(d, 6.5 * k + 0.5)).length, ...(box ? { end: { before: tidy(box.x - end[0]), below_top: tidy(end[1] - box.y), from_middle: tidy(end[0] - box.x - box.width / 2) } } : {}) };
    };

    // ---- 色 ----
    const luminance = (color) => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d');
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        const [red, green, blue] = [...context.getImageData(0, 0, 1, 1).data].map((value) => value / 255).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    };
    const colors = (root) => {
        const ground = getComputedStyle(root.querySelector('.markdag') ?? root).backgroundColor;
        const contrast = (color) => {
            const [low, high] = [luminance(ground), luminance(color)].sort((a, b) => a - b);
            return (high + 0.05) / (low + 0.05);
        };
        const strokes = [...new Set([...root.querySelectorAll('path.mdag-edge, path.mdag-edge-trunk')].map((path) => getComputedStyle(path).stroke))];
        return { least_contrast: tidy(Math.min(...strokes.map(contrast))) };
    };
    const drawn = (root) => Object.fromEntries([...root.querySelectorAll('path.mdag-edge')].map((path) => [path.dataset.key, (path.getAttribute('d') ?? '').replace(/-?\d+\.\d+/g, (number) => String(tidy(Number(number))))]));
    return { settle, watch, watchedFacts, selected, pressPoint, diffLines, draft, colors, drawn, isBent };
})();
