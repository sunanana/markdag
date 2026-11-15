// 使う側のアプリ dags-viewer が図に付ける印を、確認用の頁に写す (アプリには手を入れない)。
// 図の入れ物 (.markdag) に dv-markdag、変わったノードに dv-changed (MarkdagPane.tsx の decorateNode と同じクラス) を付け、
// html の data-theme を図の明暗 (.markdag-dark) に合わせる (アプリは同じ明暗を html と図の両方に入れる)。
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
        CHANGED.forEach(function (id) {
            var node = document.querySelector('.mdag-node[data-id="' + id + '"]');
            if (node) node.classList.add('dv-changed');
        });
        var sync = function () {
            document.documentElement.dataset.theme = root.classList.contains('markdag-dark') ? 'dark' : 'light';
        };
        sync();
        new MutationObserver(sync).observe(root, { attributes: true, attributeFilter: ['class'] });
        document.documentElement.dataset.appReady = '1';
    }
    apply();
})();
