// 座標を同じ幅の区画に分けた、物の索引。物は、かかる区画の全部に入れる。
// 区画は決まった数の列に折り返して入れるので、離れた区画の物が同じ列に混ざる。引く側は、本当にかかるかを座標で確かめる。

// 区画をこれより多くまたぐ物は、どこを引くときにも見る列に置く
const MOST_CELLS: i64 = 64;
// 列の数の下限と上限。1 つの物が同じ列に 2 度入らないよう、下限は MOST_CELLS より大きくする
const LEAST_BANDS: usize = 128;
const MOST_BANDS: usize = 1024;

pub(in crate::layout::routing) struct Bands<T> {
    // 区画の幅
    cell: f64,
    bands: Vec<Vec<T>>,
    everywhere: Vec<T>,
}

impl<T> Bands<T> {
    /// cell は区画の幅。count は、入れる物のおよその数
    pub fn new(cell: f64, count: usize) -> Self {
        let bands = count.next_power_of_two().clamp(LEAST_BANDS, MOST_BANDS);
        Bands {
            cell,
            bands: std::iter::repeat_with(Vec::new).take(bands).collect(),
            everywhere: Vec::new(),
        }
    }

    // 範囲 [low, high] のかかる区画の、始まりと数
    fn cells(&self, [low, high]: [f64; 2]) -> (i64, i64) {
        let [first, last] = [low, high].map(|value| (value / self.cell).floor() as i64);
        (first, last.saturating_sub(first).saturating_add(1))
    }

    fn band(&self, cell: i64) -> usize {
        cell as usize & (self.bands.len() - 1)
    }

    /// 範囲 range にかかる物を入れる列の全部に、put をかける
    pub fn put(&mut self, range: [f64; 2], mut put: impl FnMut(&mut Vec<T>)) {
        let (first, count) = self.cells(range);
        if count > MOST_CELLS {
            put(&mut self.everywhere);
            return;
        }
        for step in 0..count {
            let band = self.band(first.wrapping_add(step));
            put(&mut self.bands[band]);
        }
    }

    /// 範囲 range にかかる物のある列。同じ物が 2 つ以上の列に出ることがある。区画を most より多くまたぐなら None
    pub fn near(&self, range: [f64; 2], most: i64) -> Option<impl Iterator<Item = &[T]>> {
        let (first, count) = self.cells(range);
        (count <= most).then(|| {
            let near = (0..count).map(move |step| self.band(first.wrapping_add(step)));
            let near = near.map(|band| self.bands[band].as_slice());
            near.chain([self.everywhere.as_slice()])
        })
    }

    /// 座標 at にある物のある列
    pub fn at(&self, at: f64) -> [&[T]; 2] {
        let (cell, _) = self.cells([at; 2]);
        [&self.bands[self.band(cell)], &self.everywhere]
    }

    /// 列の全部
    pub fn all(&self) -> impl Iterator<Item = &[T]> {
        let everywhere = [self.everywhere.as_slice()];
        self.bands.iter().map(Vec::as_slice).chain(everywhere)
    }
}
