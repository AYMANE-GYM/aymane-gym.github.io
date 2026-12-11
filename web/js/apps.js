/**
 * 앱 목록 (화면 쪽). stats: true인 앱만 분석을 불러온다 (서버 worker/src/apps.ts에도 같은 id가 있어야 해요).
 *
 * 앱 기록은 오늘도 당구와 같은 모양을 쓴다:
 *   counts:  [{ day, ev, plat, ver, mode, game, k, n }]   날짜별 이벤트 횟수
 *   devices: [{ day, plat, ver, n }]                      날짜별 기기 수
 * 모든 앱에 공통으로 open(실행), game_start(시작), game_end(끝) 이벤트를 쓰면 기본 화면이 그대로 나온다.
 * 앱마다 따로 보고 싶은 건 sections에 카드로 넣는다. 없는 이벤트는 "모든 이벤트" 표에서 볼 수 있다.
 */
(function () {
  const DANGGU_GAME = { '4': '4구', '3': '3구', '8': '포켓볼' };
  const DANGGU_MODE = { solo: '혼자', duo: '같이', online: '온라인' };

  window.REPORT_APPS = [
    {
      id: 'danggu', name: '오늘도 당구', icon: '🎱', stats: true,
      labels: { start: '시작한 판', end: '끝낸 판', perOpen: '실행당 끝낸 판' },
      // 방식 거르기: 실행·광고 준비처럼 방식과 상관없는 기록은 항상 넣는다
      filters: [{ id: 'mode', all: '모든 방식', options: [['solo', '혼자하기'], ['duo', '같이하기'], ['online', '온라인']],
        match: (c, v) => c.mode === v || c.ev === 'open' || c.ev.startsWith('ad_') || c.ev.endsWith('_load') }],
      tiles: (R, h) => {
        const interShown = h.sum(R, 'inter_check', 'shown') - h.sum(R, 'inter_fail');
        return [[h.fmt(Math.max(0, interShown)), '전면 광고 띄움'], [h.fmt(h.sum(R, 'reward_done')), '보상형 끝까지 봄']];
      },
      daily: [['전면 띄움', (by, d) => by('inter_check', d, 'shown')], ['안내선+', (by, d) => by('item_use', d)], ['보상형 봄', (by, d) => by('reward_done', d)]],
      sections: [
        { title: '한 번 켜서 몇 판까지 하나', sub: '실행 대비',
          note: '진하게 칠한 칸이 지금 전면 광고 조건(5판)이에요.',
          render: (R, h) => h.bars(Array.from({ length: 10 }, (_, i) => ({ label: i === 9 ? '10판 이상' : `${i + 1}판 이상`, n: h.sum(R, 'session_game', String(i + 1)), cls: i === 4 ? 'hi' : '' })), h.sum(R, 'open')) },
        { title: '전면 광고', sub: '경기 끝날 때 판단',
          note: '판수 부족 = 앞 광고 뒤 5판 안 됨 · 30분 안 됨 = 시간 간격 · 준비 안 됨 = 광고를 못 불러옴',
          render: (R, h) => h.bars([
            { label: '띄움', n: h.sum(R, 'inter_check', 'shown'), cls: 'good' },
            { label: '판수 부족', n: h.sum(R, 'inter_check', 'few_games') },
            { label: '30분 안 됨', n: h.sum(R, 'inter_check', 'gap') },
            { label: '준비 안 됨', n: h.sum(R, 'inter_check', 'not_loaded') + h.sum(R, 'inter_check', 'not_ready'), cls: 'bad' },
            { label: '띄우다 실패', n: h.sum(R, 'inter_fail'), cls: 'bad' },
            { label: '불러오기 성공', n: h.sum(R, 'inter_load', 'ok') },
            { label: '불러오기 실패', n: h.sum(R, 'inter_load', 'fail'), cls: 'bad' },
          ], h.sum(R, 'inter_check')) },
        { title: '안내선+', sub: '한 판에 몇 번 썼나 (앱만)', note: '3번을 다 써야 보상형 광고 버튼이 나와요.',
          render: (R, h) => h.bars([0, 1, 2, 3, 4].map(k => ({ label: k === 4 ? '4번 (광고 충전)' : `${k}번`, n: h.sum(R, 'item_game', String(k)), cls: k >= 3 ? 'hi' : '' })), h.sum(R, 'item_game')) },
        { title: '보상형 광고', sub: '버튼부터 보상까지',
          render: (R, h) => h.bars([
            { label: '버튼 보임', n: h.sum(R, 'reward_offer') },
            { label: '누름', n: h.sum(R, 'reward_click') },
            { label: '준비 안 됨', n: h.sum(R, 'reward_notready'), cls: 'bad' },
            { label: '끝까지 봄', n: h.sum(R, 'reward_done'), cls: 'good' },
            { label: '중간에 닫음', n: h.sum(R, 'reward_skip', 'close') },
            { label: '보여 주기 실패', n: h.sum(R, 'reward_skip', 'fail'), cls: 'bad' },
            { label: '불러오기 실패', n: h.sum(R, 'reward_load', 'fail'), cls: 'bad' },
          ], h.sum(R, 'reward_offer')) },
        { title: '판당 걸린 시간',
          render: (R, h) => h.bars([['lt3', '3분 미만'], ['3-5', '3~5분'], ['5-10', '5~10분'], ['10-20', '10~20분'], ['20+', '20분 이상']].map(([k, label]) => ({ label, n: h.sum(R, 'game_end', k) })), h.sum(R, 'game_end')) },
        { title: '종목·방식별 끝낸 판',
          render: (R, h) => {
            const kinds = {};
            for (const c of R) if (c.ev === 'game_end') { const k = `${DANGGU_GAME[c.game] || c.game || '?'} · ${DANGGU_MODE[c.mode] || c.mode || '?'}`; kinds[k] = (kinds[k] || 0) + c.n; }
            return h.bars(Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(([label, n]) => ({ label, n })), h.sum(R, 'game_end'));
          } },
      ],
    },
    // 분석을 넣으면 stats: true로 바꾸고 서버(worker/src/apps.ts, wrangler.toml)에도 추가해요.
    { id: 'yahchoo', name: '오늘도 야추', icon: '🎲' },
    { id: '4s', name: '4S 챌린지 - 숫자야구', icon: '⚾' },
    { id: 'bingo', name: '오늘도 빙고', icon: '🔢' },
    { id: 'golf', name: '오늘부터 골퍼', icon: '⛳' },
    { id: 'cube', name: '틈틈이 큐브', icon: '🧊' },
    { id: 'handon', name: '하루 한돈', icon: '🪙' },
    { id: 'crane', name: '천 마리 학', icon: '🕊️' },
    { id: 'onehouse', name: '한지붕 가계부', icon: '🏠' },
    { id: 'memo', name: '한지붕 메모', icon: '📝' },
    { id: 'exrate', name: '환율 기록', icon: '💱' },
    { id: 'foldable', name: '펼쳐 뽑기', icon: '📱' },
    { id: 'folderphone', name: '마법의 폴더폰', icon: '🔮' },
    { id: 'dingdong', name: '딩동메모', icon: '🔔' },
  ];
})();
