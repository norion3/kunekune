/**
 * ==============================================================================
 * 『くねくねバトル オンライン』システム共通定数定義 (constants.js)
 * v24.3.0 カラー判別性向上＆最大6人マルチプレイ対応版:
 * ・3番目（#84cc16: 鮮やかなライムグリーン）と7番目（#eab308: 濃厚な山吹色ゴールド）の黄色被りを完全解消
 * ・広大で自由度の高い MAP_SIZE = 60000 を厳格固定
 * ・人間プレイヤー最大6名（MAX_PLAYERS = 6）＋ 自律生態系AI 94体 ＝ 合計100体スネーク
 * ・8色カラーパレット (SNAKE_COLORS) の視認性・個別識別性を完全最適化
 * ・セーフエリア・ワールド・物理定数の統一管理
 * ==============================================================================
 */

// ワールド・空間サイズ（広大な世界観を厳格維持）
export const MAP_SIZE = 60000;
export const GRID_SIZE = 250;

// プレイヤー・AI定数
// ★ GRAVITY AgentSDK 最大6名（ホスト＋ゲスト5名）＋ 自律AI 94体 ＝ 合計100体スネーク
export const TOTAL_SNAKES = 100;
export const MAX_PLAYERS = 6;
export const MAX_AIS = 94;

// 移動速度（黄金比減衰モデル基盤）
export const BASE_SPEED = 4.2;
export const BOOST_SPEED_MULT = 1.8;
export const TURN_SPEED_PLAYER = 0.16;

// セーフエリア規定値（ピクセル）
export const SAFE_INSET_TOP_GRAVITY = 104; // GRAVITYネイティブバー直下
export const SAFE_INSET_TOP_WEB = 20;      // 一般Webブラウザプレビュー用
export const SAFE_INSET_BOTTOM = 24;

// GRAVITY公式製作者 内部user_id定数（真の内部ID）
export const CREATOR_MAIN_INTERNAL_UID = '1540889251'; // norion (メイン窓口)
export const CREATOR_SUB_INTERNAL_UID  = '1542253108'; // のりおん (ゲーム開発・告知)

// ★ 8色カラーパレット（黄色の同色感を解消し、8色すべてが一瞬で判別できるよう最適化）
export const SNAKE_COLORS = [
    '#00e5ff', // 1. シアン（鮮烈な水色）
    '#ff3366', // 2. ローズレッド（鮮やかな赤）
    '#84cc16', // 3. ライムグリーン（ハッキリとした若草・黄緑）※旧#ccff33から変更
    '#ff9933', // 4. ネオンオレンジ（明るい橙色）
    '#cc66ff', // 5. パープル（明るい紫色）
    '#10b981', // 6. エメラルドグリーン（深みのある青緑）
    '#eab308', // 7. 山吹色ゴールド（温かみのある純金イエロー）※旧#ffff33から変更
    '#f472b6'  // 8. キャンディピンク（鮮やかな桃色）
];

// 環境餌カラー
export const FOOD_COLORS = ['#ffff99', '#99ffff', '#b3ff99', '#ffb3d9'];

// ==============================================================================
// ★ 【撃破時スコア還元の統一設計値】（2026-12-22 監査 H1/M2 対応）
// 撃破時の肉片還元は経路（ローカル生成／ホスト配布クラスタ／退室時／ホスト移行時）
// ごとに率・上限がバラバラで、ホスト端末だけ最大15,000pt分の肉片が出る等、
// 端末間で経済が乖離していた。設計値「被害者スコアの約22%（100〜2,000ptに
// クランプ）」へ全経路を統一し、総量計算を calcDeathDropTotal() に一本化する。
// キル吸収（キラーへの直接加算）は肉片22%と合わせて合計40%に収まるよう18%とし、
// 旧来の最低保証120pt（被害者100ptでも120ptが無から生まれるインフレ要因）は撤廃した。
// ==============================================================================
export const DEATH_DROP_RATE = 0.22;        // 肉片還元率（被害者スコア比）
export const DEATH_DROP_MIN_TOTAL = 100;    // 肉片総量の下限保証
export const DEATH_DROP_MAX_TOTAL = 2000;   // 肉片総量の上限
export const KILL_ABSORB_RATE = 0.18;       // キル吸収率（キラーへの直接加算、最低保証なし）

/**
 * 撃破時肉片の総量を全経路共通の設計値で算出する
 * @param {number} victimScore 被害者のスコア
 * @returns {number} 肉片総量（100〜2,000pt）
 */
export function calcDeathDropTotal(victimScore) {
    const v = Math.max(100, Math.floor(victimScore || 100));
    return Math.min(DEATH_DROP_MAX_TOTAL, Math.max(DEATH_DROP_MIN_TOTAL, Math.floor(v * DEATH_DROP_RATE)));
}