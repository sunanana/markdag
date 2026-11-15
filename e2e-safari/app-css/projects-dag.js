// 使う側のアプリ projects-dag が図に付ける印を、確認用の頁に写す (アプリには手を入れない)。
// 図の入れ物 (.markdag) に dv-markdag、変わったノードに dv-changed (MarkdagPane.tsx の decorateNode と同じクラス) を付ける。
// 既読にした直後のフェード (.pane.lingering の中の dv-changed) も写すため、body を .pane.lingering にする (projects-dag の CSS は明暗を持たない)。
// 付け終わったら html に data-app-ready を付ける (道具はそれを待ってから場面の手順を始める)
(function () {
    var CHANGED = [15, 17, 20, 21, 26, 60, 90, 120];
    function apply() {
        var root = document.querySelector('.markdag');
        if (!root || !window.markdagStandalone || !document.querySelector('.mdag-node')) {
            requestAnimationFrame(apply);
            return;
        }
        root.classList.add('dv-markdag');
        document.body.classList.add('pane', 'lingering');
        CHANGED.forEach(function (id) {
            var node = document.querySelector('.mdag-node[data-id="' + id + '"]');
            if (node) node.classList.add('dv-changed');
        });
        document.documentElement.dataset.appReady = '1';
    }
    apply();
})();
