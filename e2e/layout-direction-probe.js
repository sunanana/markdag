// 縦積みと枠ごとの向きの受け入れテストがページに入れる測り方 (window.layoutDirectionProbe)。例を書き起こした道具と同じ定義で測る。
// 枠のメンバー、入れ子、重なり、入り込みの定義は枠の受け入れテストと同じ (枠のグループを groupsOf に持ち、枠の矩形に重なる見えているノード)。
// library は図の座標 (onLayout の rects と edges、rect.mdag-frame と circle.mdag-aggregate-point の属性)、
// screen と standalone は描いた要素 (path.mdag-edge の両端と marker-end、circle.mdag-fold、文字の矩形) を測る。
// 測る項目: 枠、範囲の向き、親ごとの子の置き場と兄弟の並び、線の出る辺と入る辺、集約点のいる枠と数、矢じりの数、開閉の丸の位置、
// 線がノードの文字・枠のラベル・×N を通る所、選んだノードのつまみの辺。
// Playwright の addScriptTag でそのまま入れるため、TypeScript ではなく素の script にしてある (変換を通さない)
window.layoutDirectionProbe = (function createLayoutDirectionProbe() {
    const TOLERANCE = 0.5;
    const overlaps = (a, b) => a.left < b.right - TOLERANCE && b.left < a.right - TOLERANCE && a.top < b.bottom - TOLERANCE && b.top < a.bottom - TOLERANCE;
    const inside = (a, b) => a.left >= b.left - TOLERANCE && a.top >= b.top - TOLERANCE && a.right <= b.right + TOLERANCE && a.bottom <= b.bottom + TOLERANCE;
    const box = (x, y, width, height) => ({ left: x, top: y, right: x + width, bottom: y + height });
    const boxOfRect = (r) => box(r.x, r.y, r.width, r.height);

    // 名前は refText。同じ refText が 2 つ以上あれば「親/子」
    const namer = (parsed) => {
        const count = new Map();
        for (const node of parsed.nodes) count.set(node.refText, (count.get(node.refText) ?? 0) + 1);
        const byId = new Map(parsed.nodes.map((node) => [node.id, node]));
        const name = (id) => {
            const node = byId.get(id);
            if (!node) return `#${id}`;
            if (count.get(node.refText) === 1) return node.refText;
            const parent = byId.get(node.parent);
            return parent ? `${parent.refText}/${node.refText}` : node.refText;
        };
        const idOf = (text) => parsed.nodes.find((node) => name(node.id) === text)?.id;
        return { name, idOf };
    };
    const diagnosticsOf = (list) =>
        list.map((item) => ({ code: item.code, severity: item.severity, at: item.at ? `${item.at.line}:${item.at.column}+${item.at.length}` : null, message: item.message }));

    // 点が矩形のどこか。R 下線の右端、L 下線の左端、B 下線の中央 (開閉の丸の下の端を含む)、T 上の辺の中央、Ls 左の辺、Tx 上の辺 (中央でない)
    const sideOf = (rect, [x, y]) => {
        if (!rect) return '?';
        const cx = rect.x + rect.width / 2;
        const bottom = rect.y + rect.height;
        const candidates = [
            ['R', rect.x + rect.width, bottom, 8],
            ['L', rect.x, bottom, 8],
            ['T', cx, rect.y, 8],
            ['B', cx, bottom, 14],
        ];
        let best = null;
        for (const [name, ax, ay, limit] of candidates) {
            const distance = Math.hypot(ax - x, ay - y);
            if (distance <= limit && (!best || distance < best[1])) best = [name, distance];
        }
        if (best) return best[0];
        if (Math.abs(x - rect.x) <= 8 && y >= rect.y - 1 && y <= bottom + 1) return 'Ls';
        if (Math.abs(y - rect.y) <= 8 && x >= rect.x - 1 && x <= rect.x + rect.width + 1) return 'Tx';
        return '?';
    };
    // b が a のどちらにあるか
    const placeOf = (a, b) =>
        b.x >= a.x + a.width - 1 ? '右' : b.y >= a.y + a.height - 1 ? '下' : b.y + b.height <= a.y + 1 ? '上' : b.x + b.width <= a.x + 1 ? '左' : '重';

    // 枠: 図の座標の rect.mdag-frame。枠はグループの定義の順、同じグループの中は最初のメンバーの順に並べる
    const framesOf = (element, nodes, model, name) => {
        const groupsOf = (id) => model.groupsOf.get(id) ?? [];
        const groupOrder = model.groups.map((group) => group.id);
        const frames = [...element.querySelectorAll('rect.mdag-frame')]
            .map((rect) => ({
                group: rect.dataset.group ?? '',
                box: box(Number(rect.getAttribute('x')), Number(rect.getAttribute('y')), Number(rect.getAttribute('width')), Number(rect.getAttribute('height'))),
            }))
            .filter((frame) => frame.box.right > frame.box.left);
        const described = frames.map((frame) => ({ ...frame, members: nodes.filter((node) => groupsOf(node.id).includes(frame.group) && overlaps(node.box, frame.box)).map((node) => node.id) }));
        described.sort((a, b) => groupOrder.indexOf(a.group) - groupOrder.indexOf(b.group) || (a.members[0] ?? 0) - (b.members[0] ?? 0));
        const out = described.map((frame) => ({
            group: frame.group,
            members: frame.members.map(name),
            inside: described.filter((other) => other !== frame && inside(frame.box, other.box) && !inside(other.box, frame.box)).map((other) => other.group),
        }));
        const intruders = [];
        for (const frame of described) for (const node of nodes) if (!groupsOf(node.id).includes(frame.group) && overlaps(node.box, frame.box)) intruders.push(`${name(node.id)}→${frame.group}`);
        let disjoint = 0;
        let crossing = 0;
        for (let i = 0; i < described.length; i += 1) {
            for (let j = i + 1; j < described.length; j += 1) {
                const a = described[i];
                const b = described[j];
                if (!overlaps(a.box, b.box) || inside(a.box, b.box) || inside(b.box, a.box)) continue;
                if (a.members.some((id) => b.members.includes(id))) crossing += 1;
                else disjoint += 1;
            }
        }
        return { described, frames: out, intrusions: intruders.length, intruders, overlap: { disjoint, crossing } };
    };

    // 見えているノードの矩形 (図の座標。onLayout の rects のうち大きさのあるもの)
    const visibleRects = (snapshot) => new Map([...snapshot.rects].filter(([, r]) => r.width > 0 && r.height > 0));

    // 配置の事実 (図の座標)。snapshot は onLayout の最後の値
    const layoutFacts = (element, snapshot, view, model, parsed, name) => {
        const rects = visibleRects(snapshot);
        const placedEdges = snapshot.edges;
        const ids = [...rects.keys()].sort((a, b) => a - b);
        const nodes = ids.map((id) => ({ id, box: boxOfRect(rects.get(id)) }));
        let nodeOverlaps = 0;
        for (let i = 0; i < nodes.length; i += 1) for (let j = i + 1; j < nodes.length; j += 1) if (overlaps(nodes[i].box, nodes[j].box)) nodeOverlaps += 1;
        const framed = framesOf(element, nodes, model, name);

        const directions = {};
        const directionCounts = {};
        for (const id of ids) {
            const direction = view.nodeDirection(id);
            directions[name(id)] = direction;
            directionCounts[direction] = (directionCounts[direction] ?? 0) + 1;
        }
        // 親ごとの子の置き場 (右 / 下 / 上 / 左) と兄弟の並び (横 / 縦 / 混。子が 1 つなら書かない)
        const places = {};
        for (const node of parsed.nodes) {
            if (!rects.has(node.id)) continue;
            const children = parsed.nodes.filter((child) => child.parent === node.id && rects.has(child.id));
            if (children.length === 0) continue;
            const p = rects.get(node.id);
            const cs = children.map((child) => rects.get(child.id));
            let lineup = '';
            if (cs.length >= 2) {
                const across = cs.every((c, i) => i === 0 || c.x >= cs[i - 1].x + cs[i - 1].width - 1);
                const down = cs.every((c, i) => i === 0 || c.y >= cs[i - 1].y + cs[i - 1].height - 1);
                lineup = across ? '横' : down ? '縦' : '混';
            }
            places[name(node.id)] = `${placeOf(p, cs[0])}${lineup}`;
        }
        // relations の行き先が始点のどちらにあるか
        const relationPlaces = {};
        for (const relation of model.relations) {
            const s = rects.get(relation.source);
            const t = rects.get(relation.target);
            if (s && t) relationPlaces[`${relation.kind}:${name(relation.source)}>${name(relation.target)}`] = placeOf(s, t);
        }

        // 集約点: circle.mdag-aggregate-point (図の座標の属性)。いる枠は点を含むいちばん内側の枠
        const points = [...element.querySelectorAll('circle.mdag-aggregate-point')].map((circle) => {
            const key = circle.dataset.key ?? '';
            const target = Number(/>(\d+)$/.exec(key)?.[1]);
            return { key, target, x: Number(circle.getAttribute('cx')), y: Number(circle.getAttribute('cy')) };
        });
        const frameOfPoint = (x, y) => {
            const holding = framed.described.filter((frame) => x > frame.box.left && x < frame.box.right && y > frame.box.top && y < frame.box.bottom);
            holding.sort((a, b) => (a.box.right - a.box.left) * (a.box.bottom - a.box.top) - (b.box.right - b.box.left) * (b.box.bottom - b.box.top));
            return holding.map((frame) => frame.group);
        };
        const byAggregate = new Map();
        for (const placed of placedEdges) {
            if (placed.aggregate === undefined) continue;
            const list = byAggregate.get(placed.aggregate) ?? [];
            list.push(placed);
            byAggregate.set(placed.aggregate, list);
        }
        const usedPoints = new Set();
        const aggregates = [...byAggregate.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([, list]) => {
                const target = list[0].edge.target;
                const point = points.find((item, index) => item.target === target && !usedPoints.has(index));
                if (point) usedPoints.add(points.indexOf(point));
                const holding = point ? frameOfPoint(point.x, point.y) : [];
                return {
                    target: name(target),
                    sources: list.map((placed) => placed.edge.source).sort((a, b) => a - b).map(name),
                    frame: holding[0] ?? null,
                    frames_holding: holding.length,
                    direction: list[0].direction ?? null,
                };
            });

        // 線の出る辺と入る辺 (onLayout の source と target)。集約に入る線は「出る辺>P」、集約点から行き先への 1 本は aggregate:<行き先>
        const edges = {};
        const summary = {};
        const count = (text) => (summary[text] = (summary[text] ?? 0) + 1);
        for (const placed of placedEdges) {
            const { kind, source, target } = placed.edge;
            const key = `${kind}:${name(source)}>${name(target)}`;
            if (placed.aggregate !== undefined) {
                const value = `${sideOf(rects.get(source), placed.source)}>P`;
                edges[key] = value;
                count(`${kind} ${value}`);
            } else {
                const value = `${sideOf(rects.get(source), placed.source)}>${sideOf(rects.get(target), placed.target)}`;
                edges[key] = value;
                count(`${kind} ${value}`);
            }
        }
        for (const [, list] of byAggregate) {
            const placed = list[0];
            const value = `P>${sideOf(rects.get(placed.edge.target), placed.target)}`;
            edges[`aggregate:${name(placed.edge.target)}`] = value;
            count(`aggregate ${value}`);
        }
        return {
            visible: ids.length,
            direction: model.direction ?? null,
            group_directions: Object.fromEntries(model.groups.map((group) => [group.id, group.direction ?? null])),
            directions,
            direction_counts: directionCounts,
            places,
            relation_places: relationPlaces,
            frames: framed.frames,
            overlap: { ...framed.overlap, nodes: nodeOverlaps },
            intrusions: framed.intrusions,
            intruders: framed.intruders,
            aggregates,
            edges,
            edge_summary: summary,
        };
    };

    // 描いた要素の事実。矢じり、開閉の丸の位置、線が文字・枠のラベル・×N を通る所
    const drawnFacts = (element, snapshot, name) => {
        const rects = visibleRects(snapshot);
        const visibleEl = (el) => {
            if (typeof el.checkVisibility === 'function' && !el.checkVisibility()) return false;
            const r = el.getBoundingClientRect();
            return r.width > 0 || r.height > 0;
        };
        const edgePaths = [...element.querySelectorAll('path.mdag-edge[data-key]')].filter(
            (path) => !path.classList.contains('mdag-edge-casing') && !path.classList.contains('mdag-edge-hit') && visibleEl(path),
        );
        // 集約点から行き先への 1 本は aggregate:<行き先>。ほかは 種類:始点>終点
        const keyName = (key) => {
            const aggregate = /^aggregate:.*>(\d+)$/.exec(key);
            if (aggregate) return `aggregate:${name(Number(aggregate[1]))}`;
            const match = /^([a-z]+):(\d+)>(\d+)$/.exec(key);
            return match ? `${match[1]}:${name(Number(match[2]))}>${name(Number(match[3]))}` : key;
        };
        const pairOf = (key) => (key.startsWith('aggregate:') ? null : /^([a-z]+):(\d+)>(\d+)$/.exec(key));
        const arrows = edgePaths.filter((path) => path.hasAttribute('marker-end')).map((path) => keyName(path.dataset.key)).sort();
        // 開閉の丸: 中心がノードの下線の右端 (丸の半径 + 1.5 以内) か中央 (1.5 以内) か
        const folds = {};
        for (const circle of element.querySelectorAll('circle.mdag-fold[data-id]')) {
            if (!visibleEl(circle)) continue;
            const id = Number(circle.dataset.id);
            const rect = rects.get(id);
            if (!rect) continue;
            const cx = Number(circle.getAttribute('cx'));
            const r = Number(circle.getAttribute('r'));
            folds[name(id)] = Math.abs(cx - (rect.x + rect.width / 2)) <= 1.5 ? '中央' : Math.abs(cx - (rect.x + rect.width)) <= r + 1.5 ? '右端' : '他';
        }
        // 線が自分の両端でないノードの文字、枠のラベル、×N を通る (1px ごとの点、0.5 内側に縮めた矩形)
        const shrink = (r) => ({ left: r.left + 0.5, right: r.right - 0.5, top: r.top + 0.5, bottom: r.bottom - 0.5 });
        const hit = (r, [x, y]) => x > r.left && x < r.right && y > r.top && y < r.bottom;
        const texts = [];
        for (const content of element.querySelectorAll('.mdag-node .mdag-content')) {
            const id = Number(content.closest('.mdag-node').dataset.id);
            if (!rects.has(id)) continue;
            const range = document.createRange();
            range.selectNodeContents(content);
            const list = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0).map(shrink);
            if (list.length > 0) texts.push({ id, rects: list });
        }
        const frameLabels = [...element.querySelectorAll('text.mdag-frame-label')].filter(visibleEl).map((label) => ({ group: label.dataset.group ?? '', rect: shrink(label.getBoundingClientRect()) }));
        const badges = [...element.querySelectorAll('text.mdag-edge-badge')].filter((badge) => badge.textContent && visibleEl(badge)).map((badge) => ({ key: badge.dataset.key, label: badge.textContent, rect: shrink(badge.getBoundingClientRect()) }));
        const crossText = [];
        const crossFrameLabel = [];
        const crossBadge = [];
        for (const path of edgePaths) {
            const key = path.dataset.key;
            const match = pairOf(key);
            const aggregateTarget = /^aggregate:.*>(\d+)$/.exec(key);
            const own = new Set(match ? [Number(match[2]), Number(match[3])] : aggregateTarget ? [Number(aggregateTarget[1])] : []);
            const ctm = path.getScreenCTM();
            const length = path.getTotalLength();
            const pts = [];
            for (let at = 0; at <= length; at += 1) {
                const p = path.getPointAtLength(at);
                pts.push([ctm.a * p.x + ctm.c * p.y + ctm.e, ctm.b * p.x + ctm.d * p.y + ctm.f]);
            }
            for (const text of texts) if (!own.has(text.id) && text.rects.some((r) => pts.some((p) => hit(r, p)))) crossText.push(`${keyName(key)}/${name(text.id)}`);
            for (const label of frameLabels) if (pts.some((p) => hit(label.rect, p))) crossFrameLabel.push(`${keyName(key)}/${label.group}`);
            for (const badge of badges) if (badge.key !== key && pts.some((p) => hit(badge.rect, p))) crossBadge.push(`${keyName(key)}/${badge.label}`);
        }
        // 枠のラベルがノードの文字に重なる
        const labelOnText = [];
        for (const label of frameLabels) for (const text of texts) if (text.rects.some((r) => Math.min(r.right, label.rect.right) - Math.max(r.left, label.rect.left) > 0.5 && Math.min(r.bottom, label.rect.bottom) - Math.max(r.top, label.rect.top) > 0.5)) labelOnText.push(`${label.group}/${name(text.id)}`);
        // 描いた線の両端 (path の最初と最後の点。図の座標)
        const drawnEdges = {};
        for (const path of edgePaths) {
            const key = path.dataset.key;
            const match = pairOf(key);
            const length = path.getTotalLength();
            const a = path.getPointAtLength(0);
            const b = path.getPointAtLength(length);
            if (match) {
                drawnEdges[keyName(key)] = `${sideOf(rects.get(Number(match[2])), [a.x, a.y])}>${sideOf(rects.get(Number(match[3])), [b.x, b.y])}`;
            } else {
                const target = /^aggregate:.*>(\d+)$/.exec(key);
                if (target) drawnEdges[keyName(key)] = `P>${sideOf(rects.get(Number(target[1])), [b.x, b.y])}`;
            }
        }
        // 集約に入る線は終点が集約点 (P)
        const points = [...element.querySelectorAll('circle.mdag-aggregate-point')].filter(visibleEl).map((c) => [Number(c.getAttribute('cx')), Number(c.getAttribute('cy'))]);
        for (const path of edgePaths) {
            const match = pairOf(path.dataset.key);
            if (!match) continue;
            const b = path.getPointAtLength(path.getTotalLength());
            if (points.some(([x, y]) => Math.hypot(x - b.x, y - b.y) <= 4)) {
                const a = path.getPointAtLength(0);
                drawnEdges[keyName(path.dataset.key)] = `${sideOf(rects.get(Number(match[2])), [a.x, a.y])}>P`;
            }
        }
        return {
            arrowheads: arrows.length,
            arrow_edges: arrows,
            aggregate_points: points.length,
            fold_circles: folds,
            drawn_edges: drawnEdges,
            line_crosses: { text: crossText.sort(), frame_label: crossFrameLabel.sort(), badge: crossBadge.sort() },
            label_on_text: labelOnText.sort(),
        };
    };

    // 選んだノードのつまみ (子の +、兄弟の +、線を引く点) が箱のどの辺にあるか (画面の px)
    const handleSides = (container, nodeId) => {
        const node = container.querySelector(`.mdag-node[data-id="${nodeId}"] .mdag-box`);
        if (!node) return null;
        const b = node.getBoundingClientRect();
        const out = {};
        for (const handle of container.querySelectorAll('.mdag-editor-handle[data-handle]')) {
            if (typeof handle.checkVisibility === 'function' && !handle.checkVisibility()) continue;
            const r = handle.getBoundingClientRect();
            const cx = r.x + r.width / 2;
            const cy = r.y + r.height / 2;
            const kind = handle.dataset.handle;
            if (cy > b.bottom && cx > b.left && cx < b.right) out[kind] = '下';
            else if (cx > b.right && cy > b.top && cy < b.bottom) out[kind] = '右';
            else if (cx > b.right && cy >= b.bottom) out[kind] = '右下';
            else out[kind] = '他';
        }
        return out;
    };

    return { namer, diagnosticsOf, layoutFacts, drawnFacts, handleSides };
})();
