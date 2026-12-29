// 直角の線の受け入れの例を測る部品 (window.orthogonalEdgesProbe)。ページに addScriptTag でそのまま入れる。
// 測るのは、公開の入口から見えるもの (onLayout の rects と edges の points、枠と集約点と数字と開閉の丸の要素、描いた path) だけ。
// 数は図の座標の px。0.1 に丸める。
window.orthogonalEdgesProbe = (function createOrthogonalEdgesProbe() {
    const NEAR = 0.6;
    const same = (a, b, room = NEAR) => Math.abs(a - b) <= room;
    const tidy = (value) => Math.round(value * 10) / 10 || 0;
    const number = (element, name) => Number(element.getAttribute(name));

    // 名前は refText の 1 行目。同じ名前が 2 つ以上あれば「親/子」
    const namerOf = (parsed) => {
        const count = new Map();
        const firstLine = (node) => node.refText.split(/<br\s*\/?>/)[0].trim();
        for (const node of parsed.nodes) count.set(firstLine(node), (count.get(firstLine(node)) ?? 0) + 1);
        const byId = new Map(parsed.nodes.map((node) => [node.id, node]));
        return (id) => {
            const node = byId.get(id);
            if (!node) return `#${id}`;
            const parent = byId.get(node.parent);
            return count.get(firstLine(node)) === 1 || !parent ? firstLine(node) : `${firstLine(parent)}/${firstLine(node)}`;
        };
    };

    // 長さのない線分と、まっすぐ続く線分のつなぎ目を除いた点の列
    const cornersOf = (points) => {
        const kept = [];
        for (const point of points) {
            const last = kept.at(-1);
            if (last && same(last[0], point[0], 0.05) && same(last[1], point[1], 0.05)) continue;
            const before = kept.at(-2);
            if (before && ((same(before[0], last[0], 0.05) && same(last[0], point[0], 0.05)) || (same(before[1], last[1], 0.05) && same(last[1], point[1], 0.05)))) kept.pop();
            kept.push(point);
        }
        return kept;
    };
    const segmentsOf = (points) => points.slice(1).map((to, at) => ({ from: points[at], to, axis: same(points[at][1], to[1], 0.05) ? 0 : 1, at }));
    const headingOf = ({ from, to, axis }) => (axis === 0 ? (to[0] > from[0] ? '右' : '左') : to[1] > from[1] ? '下' : '上');
    const OPPOSITE = { 右: '左', 左: '右', 上: '下', 下: '上' };

    // 端の高さ (横から付くとき) か横の位置 (上下から付くとき) が、ノードのどこか
    const placeOn = (rect, point, side, titleLine) => {
        if (!rect) return '-';
        if (side === '上' || side === '下') return same(point[0], rect.x + rect.width / 2, 1) ? '中央' : `中央${point[0] > rect.x + rect.width / 2 ? '+' : ''}${tidy(point[0] - rect.x - rect.width / 2)}`;
        if (same(point[1], rect.y + rect.height, 1.6)) return '下線';
        const off = tidy(point[1] - rect.y - titleLine);
        return same(off, 0, 1) ? '題' : `題${off > 0 ? '+' : ''}${off}`;
    };

    const facts = (element, snapshot, view) => {
        const { parsed, model } = view.getDocument();
        const name = namerOf(parsed);
        const rects = new Map([...snapshot.rects].filter(([, rect]) => rect.width > 0 && rect.height > 0));
        // 題の 1 行目の真ん中の、箱の上からの高さ
        const scale = view.getTransform().k;
        const titleOf = (id) => {
            const box = element.querySelector(`.mdag-node[data-id="${id}"] .mdag-content`);
            const outer = element.querySelector(`.mdag-node[data-id="${id}"] .mdag-box`);
            if (!box || !outer) return 10;
            const line = parseFloat(getComputedStyle(box).lineHeight);
            return (box.getBoundingClientRect().top - outer.getBoundingClientRect().top) / scale + (Number.isFinite(line) ? line : 20) / 2;
        };
        const frames = [...element.querySelectorAll('rect.mdag-frame')].map((rect) => ({ group: rect.dataset.group ?? '', x: number(rect, 'x'), y: number(rect, 'y'), width: number(rect, 'width'), height: number(rect, 'height') }));
        const labels = [...element.querySelectorAll('text.mdag-frame-label')].map((text) => {
            // Firefox の getBBox は縁取りの太さも含むので、左の端は属性で読む
            const { y, width, height } = text.getBBox();
            const x = number(text, 'x');
            return { text: text.textContent, group: text.dataset.group ?? '', x, y, width, height };
        });
        const circles = [...element.querySelectorAll('circle.mdag-fold')].filter((circle) => number(circle, 'r') > 0).map((circle) => ({ id: Number(circle.dataset.id), x: number(circle, 'cx'), y: number(circle, 'cy'), r: number(circle, 'r') }));

        const lines = snapshot.edges.map((placed) => {
            const points = cornersOf((placed.points ?? [placed.source, placed.target]).map(([x, y]) => [x, y]));
            const { kind, source, target } = placed.edge;
            return { kind, source, target, points, segments: segmentsOf(points), key: `${kind}:${name(source)}>${name(target)}`, members: placed.edge.memberRelationIndexes?.length ?? 0 };
        });

        // 枠の辺を横切る所。「枠の id と辺」を、線の進む順に
        const crossed = (line) => {
            const all = [];
            for (const { from, to, axis, at } of line.segments) {
                for (const { group, x, y, width, height } of frames) {
                    const [start, end, lines2, sides, low, high] = axis === 0 ? [from[0], to[0], [x, x + width], ['左', '右'], y, y + height] : [from[1], to[1], [y, y + height], ['上', '下'], x, x + width];
                    const across = from[1 - axis];
                    if (across <= low || across >= high) continue;
                    for (const [index, edge] of lines2.entries()) if (Math.min(start, end) < edge && Math.max(start, end) > edge) all.push({ at: at * 1e6 + Math.abs(edge - start), text: `${group} ${sides[index]}` });
                }
            }
            return all.sort((a, b) => a.at - b.at).map(({ text }) => text);
        };

        // 同じ始点から出て同じ所を通る長さ。分かれる所から着く所までを、着く向きの px で
        const along = (points, distance) => {
            let left = distance;
            for (const { from, to, axis } of segmentsOf(points)) {
                const length = Math.abs(to[axis] - from[axis]);
                if (left <= length) return axis === 0 ? [from[0] + Math.sign(to[0] - from[0]) * left, from[1]] : [from[0], from[1] + Math.sign(to[1] - from[1]) * left];
                left -= length;
            }
            return null;
        };
        const sharedLength = (a, b) => {
            let at = 0;
            for (; ; at += 0.5) {
                const [mine, theirs] = [along(a, at), along(b, at)];
                if (!mine || !theirs || !same(mine[0], theirs[0]) || !same(mine[1], theirs[1])) return Math.max(0, at - 0.5);
            }
        };
        const splitOf = (line) => {
            const others = lines.filter((other) => other !== line && other.source === line.source && other.kind !== 'join' && line.kind !== 'join');
            const shared = Math.max(0, ...others.map((other) => sharedLength(line.points, other.points)));
            if (shared < 1) return null;
            const point = along(line.points, shared);
            const axis = line.segments.at(-1).axis;
            const rect = rects.get(line.target);
            const edge = axis === 0 ? (line.segments.at(-1).to[0] > line.segments.at(-1).from[0] ? rect.x : rect.x + rect.width) : line.segments.at(-1).to[1] > line.segments.at(-1).from[1] ? rect.y : rect.y + rect.height;
            return { from_exit: Math.round(shared), before_target: Math.round(Math.abs(edge - point[axis])) };
        };

        // ツリーの線の、親の色で描く幹の終わりから子の辺まで (着く向きの px)。幹がなければ null
        const trunks = [...element.querySelectorAll('path.mdag-edge-trunk')].filter((path) => (path.getAttribute('d') ?? '') !== '');
        const ownFrom = (line) => {
            if (line.kind !== 'tree') return null;
            const { axis, from, to } = line.segments.at(-1);
            const isOnTrunk = ([x, y]) => trunks.some((path) => path.isPointInStroke(new DOMPoint(x, y)));
            let end = null;
            for (let at = 0; ; at += 0.25) {
                const point = along(line.points, at);
                if (!point) break;
                if (isOnTrunk(point)) end = point;
            }
            if (end === null) return null;
            const rect = rects.get(line.target);
            const edge = axis === 0 ? (to[0] > from[0] ? rect.x : rect.x + rect.width) : rect.y;
            return Math.round(Math.abs(edge - end[axis]));
        };
        // 最後に枠の辺を横切ったあとの曲がりの数
        const bendsOutside = (line) => {
            const insideAny = ([x, y]) => frames.some((frame) => x > frame.x && x < frame.x + frame.width && y > frame.y && y < frame.y + frame.height);
            const turns = line.points.slice(1, -1).map(insideAny);
            return turns.length - 1 - turns.lastIndexOf(true);
        };
        // 枠の中を走る線分から、枠の辺までのいちばん近い距離。向きごと
        const marginsOf = (line) => {
            const margins = {};
            for (const { group, x, y, width, height } of frames) {
                for (const { from, to, axis } of line.segments) {
                    const at = from[1 - axis];
                    const [low, high, one, two] = axis === 0 ? [y, y + height, x, x + width] : [x, x + width, y, y + height];
                    const [start, end] = [from[axis], to[axis]].sort((a, b) => a - b);
                    if (at <= low || at >= high || Math.min(end, two) - Math.max(start, one) < 6) continue;
                    const sides = axis === 0 ? ['上', '下'] : ['左', '右'];
                    const own = (margins[group] ??= {});
                    for (const [side, room] of [[sides[0], at - low], [sides[1], high - at]]) own[side] = Math.min(own[side] ?? Infinity, tidy(room));
                }
            }
            return { margins };
        };
        // 枠の辺と 12px より長く並ぶ所の、辺からのいちばん近い距離。辺の内と外のどちらでも。枠ごと
        const alongFrames = (line) => {
            const found = [];
            for (const frame of frames) {
                for (const { from, to, axis } of line.segments) {
                    const [low, high] = axis === 0 ? [frame.x, frame.x + frame.width] : [frame.y, frame.y + frame.height];
                    const [start, end] = [from[axis], to[axis]].sort((a, b) => a - b);
                    if (Math.min(end, high) - Math.max(start, low) <= 12) continue;
                    const edges = axis === 0 ? [frame.y, frame.y + frame.height] : [frame.x, frame.x + frame.width];
                    for (const edge of edges) found.push([frame.group, Math.abs(from[1 - axis] - edge)]);
                }
            }
            return found;
        };
        const nearestFrames = (line) => {
            const nearest = {};
            for (const [group, room] of alongFrames(line)) nearest[group] = Math.min(nearest[group] ?? Infinity, tidy(room));
            return nearest;
        };

        const lineFacts = {};
        for (const line of lines) {
            if (line.segments.length === 0) {
                lineFacts[line.key] = { missing: true };
                continue;
            }
            const [first, last] = [line.segments[0], line.segments.at(-1)];
            const [out, into] = [headingOf(first), OPPOSITE[headingOf(last)]];
            const crossings = crossed(line);
            const split = splitOf(line);
            lineFacts[line.key] = {
                out,
                out_at: placeOn(rects.get(line.source), first.from, out, titleOf(line.source)),
                into,
                into_at: placeOn(rects.get(line.target), last.to, into, titleOf(line.target)),
                bends: line.points.length - 2,
                frames: crossings,
                split: split?.before_target ?? null,
                shared: split?.from_exit ?? 0,
                members: line.members,
                own_from: ownFrom(line),
                bends_outside: bendsOutside(line),
                under_target: line.points.some(([, y]) => y > rects.get(line.target).y + rects.get(line.target).height + 1),
                from_frame: nearestFrames(line),
                ...marginsOf(line),
            };
        }

        // ---- 決まりを破る所 ----
        const broken = { diagonal: [], missing: [], on_node: [], on_label: [], on_fold: [], near_frame: [], close_lines: [], backward: [] };
        const hits = ({ from, to }, { x, y, width, height }, room = 0) => Math.max(from[0], to[0]) > x - room && Math.min(from[0], to[0]) < x + width + room && Math.max(from[1], to[1]) > y - room && Math.min(from[1], to[1]) < y + height + room;
        for (const line of lines) {
            if (line.points.length < 2) broken.missing.push(line.key);
            for (const [group, room] of alongFrames(line)) if (room < 13.5) broken.near_frame.push(`${line.key} が ${group} の辺から ${tidy(room)}`);
            for (const segment of line.segments) {
                if (!same(segment.from[0], segment.to[0], 0.05) && !same(segment.from[1], segment.to[1], 0.05)) broken.diagonal.push(line.key);
                // 端の付く辺は箱の辺の上なので、箱を 1px 内側に縮めて調べる
                for (const [id, rect] of rects) {
                    const inner = { x: rect.x + 1, y: rect.y + 1, width: rect.width - 2, height: rect.height - 2 };
                    if (hits(segment, inner)) broken.on_node.push(`${line.key} が ${name(id)}`);
                }
                for (const label of labels) if (hits(segment, { x: label.x + 1, y: label.y + 1, width: label.width - 2, height: label.height - 2 })) broken.on_label.push(`${line.key} が ${label.text}`);
                for (const circle of circles) {
                    if (circle.id === line.source && segment.at === 0) continue;
                    if (hits(segment, { x: circle.x - circle.r + 1, y: circle.y - circle.r + 1, width: circle.r * 2 - 2, height: circle.r * 2 - 2 })) broken.on_fold.push(`${line.key} が ${name(circle.id)}`);
                }
            }
        }
        // 別のまとまり (同じ始点の線、同じ合流の線は 1 つのまとまり。行き先が同じ矢印どうしも除く) の線どうしが、8px より近いまま 60px より長く並ぶ所
        const bundleOf = (line) => (line.kind === 'join' ? `join ${line.target}` : `from ${line.source}`);
        for (const [at, a] of lines.entries()) {
            for (const b of lines.slice(at + 1)) {
                if (bundleOf(a) === bundleOf(b) || (a.target === b.target && a.kind !== 'tree' && b.kind !== 'tree') || (a.kind === 'join' && b.kind === 'join')) continue;
                for (const one of a.segments) {
                    for (const two of b.segments) {
                        if (one.axis !== two.axis) continue;
                        const gap = Math.abs(one.from[1 - one.axis] - two.from[1 - two.axis]);
                        const spans = [one, two].map((segment) => [segment.from[segment.axis], segment.to[segment.axis]].sort((x, y) => x - y));
                        const length = Math.min(spans[0][1], spans[1][1]) - Math.max(spans[0][0], spans[1][0]);
                        if (gap < 8 && length > 60) broken.close_lines.push(`${a.key} と ${b.key} が ${tidy(gap)}`);
                    }
                }
            }
        }
        // 戻る線でない線が、進む向き (始点を出る向き) と逆へ進む所
        for (const line of lines) {
            const [source, target] = [rects.get(line.source), rects.get(line.target)];
            if (!source || !target || line.segments.length === 0) continue;
            const isAhead = target.x >= source.x + source.width - 1 || target.y >= source.y + source.height - 1;
            if (!isAhead) continue;
            const back = target.x >= source.x + source.width - 1 ? '左' : '上';
            const forbidden = view.nodeDirection(line.source) === view.nodeDirection(line.target) ? line.segments.filter((segment) => headingOf(segment) === back && (back === '左' ? view.nodeDirection(line.source) === 'LR' : view.nodeDirection(line.source) === 'TB')) : [];
            if (forbidden.length > 0) broken.backward.push(line.key);
        }

        // ---- 交差 (別のまとまりの線どうし。枠の中と外に分ける) ----
        const crossingPoints = new Map();
        for (const [at, a] of lines.entries()) {
            for (const b of lines.slice(at + 1)) {
                if (a.source === b.source && a.kind !== 'join' && b.kind !== 'join') continue;
                for (const one of a.segments) {
                    for (const two of b.segments) {
                        if (one.axis === two.axis) continue;
                        const [flat, tall] = one.axis === 0 ? [one, two] : [two, one];
                        const [x, y] = [tall.from[0], flat.from[1]];
                        const inX = x > Math.min(flat.from[0], flat.to[0]) + 0.5 && x < Math.max(flat.from[0], flat.to[0]) - 0.5;
                        const inY = y > Math.min(tall.from[1], tall.to[1]) + 0.5 && y < Math.max(tall.from[1], tall.to[1]) - 0.5;
                        if (inX && inY) crossingPoints.set(`${tidy(x)},${tidy(y)}`, [x, y]);
                    }
                }
            }
        }
        const inFrame = ([x, y]) => frames.filter((frame) => x > frame.x && x < frame.x + frame.width && y > frame.y && y < frame.y + frame.height).sort((a, b) => a.width * a.height - b.width * b.height)[0]?.group ?? '外';
        // 集約点の上は、同じ項目から出る線どうしの重なりなので、交差に数えない
        const points = [...element.querySelectorAll('circle.mdag-aggregate-point')].map((circle) => [number(circle, 'cx'), number(circle, 'cy')]);
        for (const [key, [x, y]] of crossingPoints) if (points.some((point) => same(point[0], x) && same(point[1], y))) crossingPoints.delete(key);
        const crossings = { 全部: crossingPoints.size };
        for (const point of crossingPoints.values()) crossings[inFrame(point)] = (crossings[inFrame(point)] ?? 0) + 1;
        crossings.外 ??= 0;

        // ---- 集約点 ----
        // 同じ所に重なる丸は 1 つに見えるので、1 つと数える
        const joins = [...new Map(points.map((point) => [point.map((at) => Math.round(at)).join(','), point])).values()].map((point) => {
            const through = lines.filter((line) => line.kind === 'join' && line.segments.some(({ from, to, axis }) => same(point[1 - axis], from[1 - axis], 1) && point[axis] > Math.min(from[axis], to[axis]) - 1 && point[axis] < Math.max(from[axis], to[axis]) + 1));
            // 集約点から行き先までの曲がりの数
            const after = Math.max(...through.map((line) => line.segments.length - 1 - line.segments.findLastIndex(({ from, to, axis }) => same(point[1 - axis], from[1 - axis], 1) && point[axis] >= Math.min(from[axis], to[axis]) - 1 && point[axis] <= Math.max(from[axis], to[axis]) + 1)));
            return { point, bends_after: after, frame: inFrame(point), sources: [...new Set(through.map((line) => name(line.source)))], targets: [...new Set(through.map((line) => name(line.target)))] };
        });
        joins.sort((a, b) => a.point[1] - b.point[1] || a.point[0] - b.point[0]);

        // ---- 枠 ----
        const frameFacts = {};
        for (const frame of frames) {
            const members = [...rects].filter(([id]) => (model.groupsOf.get(id) ?? []).includes(frame.group));
            const inside = members.filter(([, rect]) => rect.x >= frame.x - 1 && rect.x + rect.width <= frame.x + frame.width + 1 && rect.y >= frame.y - 1 && rect.y + rect.height <= frame.y + frame.height + 1);
            const [left, top, right, bottom] = [Math.min(...inside.map(([, rect]) => rect.x)), Math.min(...inside.map(([, rect]) => rect.y)), Math.max(...inside.map(([, rect]) => rect.x + rect.width)), Math.max(...inside.map(([, rect]) => rect.y + rect.height))];
            const label = labels.find((label) => label.group === frame.group && label.x >= frame.x - 40 && label.x < frame.x + frame.width);
            frameFacts[frame.group] = { left: tidy(left - frame.x), top: tidy(top - frame.y), right: tidy(frame.x + frame.width - right), bottom: tidy(frame.y + frame.height - bottom), label: label ? tidy(label.x - frame.x) : null, rect: [frame.x, frame.y, frame.width, frame.height].map(tidy) };
        }
        const ids = new Map(parsed.nodes.map((node) => [name(node.id), node.id]));
        // 名前か、[枠の id] の矩形
        const boxOf = (text) => {
            const frame = /^\[(.+)\]$/.exec(text);
            return frame ? frames.find(({ group }) => group === frame[1]) : rects.get(ids.get(text));
        };
        // 「甲 → 乙」は甲の右から乙の左まで、「甲 ↓ 乙」は甲の下から乙の上まで
        const gap = (text) => {
            const [, a, arrow, b] = /^(.+) (→|↓) (.+)$/.exec(text) ?? [];
            const [one, two] = [boxOf(a), boxOf(b)];
            if (!one || !two) return null;
            return tidy(arrow === '→' ? two.x - one.x - one.width : two.y - one.y - one.height);
        };
        // 2 本の線の、同じ向きに並ぶ所のいちばん狭い間。「線 | 線 縦」か「線 | 線 横」
        const apart = (text) => {
            const [, a, b, direction] = /^(.+) \| (.+) (縦|横)$/.exec(text) ?? [];
            const axis = direction === '横' ? 0 : 1;
            const [one, two] = [a, b].map((key) => lines.find((line) => line.key === key)?.segments.filter((segment) => segment.axis === axis) ?? []);
            const spans = (segment) => [segment.from[axis], segment.to[axis]].sort((x, y) => x - y);
            const gaps = one.flatMap((mine) => two.filter((other) => Math.min(spans(mine)[1], spans(other)[1]) - Math.max(spans(mine)[0], spans(other)[0]) > 1).map((other) => Math.abs(mine.from[1 - axis] - other.from[1 - axis])));
            return gaps.length === 0 ? null : tidy(Math.min(...gaps));
        };
        // 1 つの行き先へ集まる、始点の違う線の縦の線分。隣どうしのいちばん狭い間
        const columns = (text) => {
            const target = ids.get(text);
            const all = [...new Set(lines.filter((line) => line.target === target && line.kind !== 'tree').flatMap((line) => line.segments.filter(({ axis }) => axis === 1).map(({ from }) => tidy(from[0]))))].sort((a, b) => a - b);
            return { count: all.length, min_gap: all.length < 2 ? null : tidy(Math.min(...all.slice(1).map((x, at) => x - all[at]))) };
        };
        // 枠のラベルの左の端から、左にあるいちばん近い縦の線まで
        const labelAfterLine = (group) => {
            const label = labels.find((label) => label.group === group);
            const near = lines.flatMap((line) => line.segments).filter(({ from, to, axis }) => axis === 1 && Math.min(from[1], to[1]) < label.y + label.height && Math.max(from[1], to[1]) > label.y && from[0] <= label.x).map(({ from }) => label.x - from[0]);
            return near.length === 0 ? null : tidy(Math.min(...near));
        };
        // ---- ノードの下線と開閉の丸 ----
        const ruleOf = (text) => {
            const id = ids.get(text);
            const rect = rects.get(id);
            const line = element.querySelector(`.mdag-underline[data-id="${id}"]`);
            const circle = element.querySelector(`circle.mdag-fold[data-id="${id}"]`);
            const heightOf = (y) => (same(y, rect.y + rect.height, 1.6) ? '下線' : same(y, rect.y + titleOf(id), 1.6) ? '題' : tidy(y - rect.y));
            const titleEnd = () => {
                const range = document.createRange();
                const box = element.querySelector(`.mdag-node[data-id="${id}"] .mdag-content`);
                const texts = [];
                const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
                while (walker.nextNode()) if (!walker.currentNode.parentElement.closest('.mdag-details') && walker.currentNode.textContent.trim() !== '') texts.push(walker.currentNode);
                const ends = texts.flatMap((text) => {
                    range.selectNodeContents(text);
                    return [...range.getClientRects()].map((box) => box.right);
                });
                return (Math.max(...ends) - element.getBoundingClientRect().left - view.getTransform().x) / scale;
            };
            return {
                rule: line ? heightOf(number(line, 'y1')) : 'なし',
                // 題の字の右端から線の始まりまで
                rule_after_title: line && heightOf(number(line, 'y1')) === '題' ? tidy(number(line, 'x1') - titleEnd()) : null,
                fold: circle && number(circle, 'r') > 0 ? heightOf(number(circle, 'cy')) : null,
            };
        };

        // ---- ×N の数字 ----
        const boxesOf = (selector) => [...element.querySelectorAll(selector)].map((text) => ({ text: text.textContent, box: text.getBBox() }));
        const badgeFacts = boxesOf('.mdag-edge-badge').map(({ text, box }) => {
            const inner = { x: box.x + 1, y: box.y + 2, width: box.width - 2, height: box.height - 4 };
            const over = [];
            for (const [id, rect] of rects) if (inner.x < rect.x + rect.width && rect.x < inner.x + inner.width && inner.y < rect.y + rect.height && rect.y < inner.y + inner.height) over.push(`ノード ${name(id)}`);
            for (const label of labels) if (inner.x < label.x + label.width && label.x < inner.x + inner.width && inner.y < label.y + label.height && label.y < inner.y + inner.height) over.push(`ラベル ${label.text}`);
            for (const line of lines) if (line.segments.some((segment) => hits(segment, inner))) over.push(`線 ${line.key}`);
            for (const frame of frames) {
                const corners = [[frame.x, frame.y], [frame.x + frame.width, frame.y], [frame.x + frame.width, frame.y + frame.height], [frame.x, frame.y + frame.height]];
                if (corners.some((from, at) => hits({ from, to: corners[(at + 1) % 4] }, inner))) over.push(`枠の辺 ${frame.group}`);
            }
            const middle = [box.x + box.width / 2, box.y + box.height / 2];
            // いちばん近いノードと、そこまでの距離
            const near = [...rects].map(([id, rect]) => [name(id), Math.hypot(Math.max(rect.x - middle[0], 0, middle[0] - rect.x - rect.width), Math.max(rect.y - middle[1], 0, middle[1] - rect.y - rect.height))]).sort((a, b) => a[1] - b[1])[0];
            return { text, over: [...new Set(over)], near: near[0], distance: tidy(near[1]) };
        });

        return { lines: lineFacts, broken: Object.entries(broken).flatMap(([key, all]) => [...new Set(all)].map((text) => `${key} ${text}`)), crossings, joins, frames: frameFacts, labels, circles, gap, apart, columns, labelAfterLine, ruleOf, badges: badgeFacts, rect: (text) => rects.get(ids.get(text)), points: Object.fromEntries(lines.map((line) => [line.key, line.points.map((point) => point.map(tidy))])), visible: rects.size };
    };
    return { facts };
})();
