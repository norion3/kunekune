// ==============================================================================
// 『くねくねバトル オンライン』ワールド・動的チャンク餌・決定論的シード生成 (world.js)
// v49.1.0 初期スコア100整合（撃破残骸最低保証適正化）版:
// ・【初期スコア100適正化（撃破残骸最低保証スコアの同期）】
// 　初期スコア100への改定に合わせ、撃破時残骸計算の最低保証スコアを
// 　50 から 100（Math.max(100, snake.score || 100)）へ整合！開幕直後のキル報酬を保証
// ・【超大型ボス撃破残骸の高密度凝縮（レイドボーナス化）】
// 　スコア数万pt（ワールドボス等）の超巨大スネーク撃破時、ドロップ個数の上限（最大38個）
// 　を厳格に死守して配列枠（600個）のパンクを100%防止！
// 　その代わり、肉片1粒あたりの価値（val）を最大400pt、粒サイズ（size）を最大18px
// 　（黄金特大パルスオーラ）へ凝縮させ、一瞬でスコアが跳ね上がる超爽快なレイド討伐ボーナスへ進化
// ・【全人間プレイヤー視界共有・公平残骸ドロップ保護（TTL: 30秒）維持】
// 　ホスト・ゲスト問わず人間プレイヤーの近く（4,500px以内）にある撃破残骸は30秒間保護
// ・【人間不在・遠隔地AI肉片の超高速回収（TTL: 7秒）維持】
// ・【最大保持上限（MAX_DROP_FOODS = 600）＆人間視界優先保護間引き維持】
// ・【未生成チャンク捕食キャッシュ（unprocessedPicks）によるゾンビ餌防止維持】
// ・【自機胴体の下敷き完全回避＆適正外側放射爆散維持】
// ・【撃破破裂パーティクル演出の強化維持】32個一斉爆散
// ・【捕食CCD変位上限二乗値の適正化維持】MAX_CCD_DISPLACEMENT_SQ = 10,000
// ・【パーティクル配列のFIFOハードキャップ防護維持】MAX_PARTICLES = 300
// ・【パーティクル完全オブジェクトプール化維持】particlePool（最大512個）
// ・【無限餌増殖(ボーダーダンス)の完全根絶維持】FIFOリングバッファ管理(最大4,096件)
// ・【整数ビット演算ハッシュによる文字列アロケーション完全根絶維持】
// ・【画面外遠隔チャンクの即時回収維持】保持上限500チャンク
// ・【ゼロアロケーション描画バケット維持】
// ==============================================================================

import { MAP_SIZE, GRID_SIZE, FOOD_COLORS, calcDeathDropTotal } from './constants.js';
import { NetworkManager } from './network.js';

// 消費ビットマスクの最大キャッシュ保持チャンク数（メモリリーク防止 ＆ 長期エコシステム維持）
const MAX_CONSUMED_CACHE_SIZE = 4096;

// ★ 未生成チャンク捕食キャッシュの最大保持件数（メモリリーク防止）
const MAX_UNPROCESSED_PICKS = 512;

// ★ CCD変位上限二乗値（100px相当: 通常ブースト時の高速移動を網羅し、ワープ時のフードトンネリングを遮断）
const MAX_CCD_DISPLACEMENT_SQ = 10000;

// ★ 肉片ドロップ最大保持上限（400 ➔ 600 へ適正拡張）
const MAX_DROP_FOODS = 600;

// ★ パーティクルオブジェクトプールの最大保持上限
const MAX_PARTICLE_POOL = 512;

// ★ パーティクル配列の最大保持上限（描画飽和・FPS急降下防止）
const MAX_PARTICLES = 300;

export class WorldManager {
    constructor() {
        this.foodGrid = new Map();
        this.generatedChunks = new Set();
        this.dropFoods = [];
        this.particles = [];

        // ★ パーティクル再利用バッファ（ヒープ新規生成根絶用）
        this.particlePool = [];

        // ★ チャンクアンロード後も捕食履歴を保持し続ける軽量ビットマスクキャッシュ（FIFOリング制限付き）
        // キー: チャンクキー ((gx + 10) << 16) | (gy + 10), 値: 32bitビットマスク (Bit i = 餌インデックス i が消費済みか)
        this.consumedFoodBits = new Map();

        // ★ 未生成チャンクに対する他走者の捕食座標一時キャッシュ [{ x, y, time }]
        this.unprocessedPicks = [];

        // ゼロアロケーション用色別描画バケット
        this.batchBuckets = new Map();
        // 大餌・肉片専用オーラ描画用バッファ [x, y, radius]
        this.bigAuraBuffer = [];
    }

    clear() {
        this.foodGrid.clear();
        this.generatedChunks.clear();
        this.dropFoods = [];

        // 使用中パーティクルをプールへ返却してクリア
        const pLen = this.particles.length;
        for (let i = 0; i < pLen; i++) {
            if (this.particlePool.length < MAX_PARTICLE_POOL) {
                this.particlePool.push(this.particles[i]);
            }
        }
        this.particles.length = 0;

        this.consumedFoodBits.clear();
        this.unprocessedPicks.length = 0;
        this.batchBuckets.clear();
        this.bigAuraBuffer.length = 0;
    }

    /**
     * パーティクル取得ヘルパー（オブジェクトプール再利用）
     */
    _obtainParticle(x, y, vx, vy, life, color) {
        let p;
        if (this.particlePool.length > 0) {
            p = this.particlePool.pop();
            p.x = x;
            p.y = y;
            p.vx = vx;
            p.vy = vy;
            p.life = life;
            p.color = color;
        } else {
            p = { x, y, vx, vy, life, color };
        }
        return p;
    }

    /**
     * 決定論的疑似乱数生成器（線形合同法: LCG）
     * チャンク座標とワールドシードから全端末で寸分違わず同じ乱数列を生成
     * @param {number} seed 
     * @returns {function(): number} 0.0 以上 1.0 未満の浮動小数点数を返す乱数関数
     */
    createChunkPRNG(seed) {
        let s = Math.abs(seed | 0) || 12345678;
        return function() {
            s = (s * 1664525 + 1013904223) >>> 0;
            return s / 4294967296;
        };
    }

    /**
     * 消費ビットマスクの安全な記録ヘルパー（FIFOリングバッファ管理）
     * @param {number} chunkIntKey 
     * @param {number} foodIdx 
     */
    _recordConsumedBit(chunkIntKey, foodIdx) {
        const curMask = this.consumedFoodBits.get(chunkIntKey) || 0;
        this.consumedFoodBits.set(chunkIntKey, curMask | (1 << foodIdx));

        // メモリ上限管理：最大件数を超えた場合、最も古い探索履歴から順に安全削除（FIFO）
        if (this.consumedFoodBits.size > MAX_CONSUMED_CACHE_SIZE) {
            const oldestKey = this.consumedFoodBits.keys().next().value;
            if (oldestKey !== undefined) {
                this.consumedFoodBits.delete(oldestKey);
            }
        }
    }

    // プレイヤー視界周辺のチャンクを動的生成（ズーム時のチャンク大爆発ガード付き）
    updateChunks(playerX, playerY, viewRadius) {
        const clampedRadius = Math.min(8000, viewRadius);

        const minGx = Math.max(0, Math.floor((playerX - clampedRadius) / GRID_SIZE));
        const maxGx = Math.min(Math.floor(MAP_SIZE / GRID_SIZE), Math.floor((playerX + clampedRadius) / GRID_SIZE));
        const minGy = Math.max(0, Math.floor((playerY - clampedRadius) / GRID_SIZE));
        const maxGy = Math.min(Math.floor(MAP_SIZE / GRID_SIZE), Math.floor((playerY + clampedRadius) / GRID_SIZE));

        for (let gx = minGx; gx <= maxGx; gx++) {
            for (let gy = minGy; gy <= maxGy; gy++) {
                const intKey = ((gx + 10) << 16) | (gy + 10);
                if (!this.generatedChunks.has(intKey)) {
                    this.generatedChunks.add(intKey);
                    this.spawnChunkFoods(gx, gy, intKey);
                }
            }
        }

        // =========================================================================
        // ★ 【画面外遠隔チャンクの即時回収】
        // 保持上限を 2,500 ➔ 500 に縮小し、画面外の不要な餌を即時破棄してスッキリ化
        // =========================================================================
        if (this.generatedChunks.size > 500) {
            const deleteKeys = [];
            const maxDistSq = (clampedRadius * 1.35) ** 2;

            for (let intKey of this.generatedChunks) {
                const gx = (intKey >> 16) - 10;
                const gy = (intKey & 0xFFFF) - 10;
                const cx = gx * GRID_SIZE;
                const cy = gy * GRID_SIZE;
                const distSq = (cx - playerX) ** 2 + (cy - playerY) ** 2;
                if (distSq > maxDistSq) {
                    deleteKeys.push(intKey);
                }
            }

            for (let k of deleteKeys) {
                this.generatedChunks.delete(k);
                this.foodGrid.delete(k);
            }
        }
    }

    /**
     * ホットスポット群生地 ＆ 3段階美麗餌生成（未生成捕食キャッシュ照合対応版）
     */
    spawnChunkFoods(gx, gy, intKey = null) {
        const baseSeed = (NetworkManager && NetworkManager.currentSeed) ? NetworkManager.currentSeed : 12345678;
        const chunkSeed = (baseSeed ^ (gx * 73856093) ^ (gy * 19349663)) >>> 0;
        const prng = this.createChunkPRNG(chunkSeed);

        // 環境勾配アルゴリズム：中心に近いほどホットスポット発生率上昇
        const chunkCenterX = gx * GRID_SIZE + GRID_SIZE / 2;
        const chunkCenterY = gy * GRID_SIZE + GRID_SIZE / 2;
        const mapCenterX = MAP_SIZE / 2;
        const mapCenterY = mapCenterX;

        const dxCenter = chunkCenterX - mapCenterX;
        const dyCenter = chunkCenterY - mapCenterY;
        const distFromCenter = Math.sqrt(dxCenter * dxCenter + dyCenter * dyCenter);

        const maxDist = MAP_SIZE * 0.5;
        const centerProximity = Math.max(0, Math.min(1.0, 1.0 - (distFromCenter / maxDist)));

        // 5%ホットスポット（密集地帯）
        const hotspotThreshold = 0.05 + centerProximity * 0.05;
        const isHotspot = prng() < hotspotThreshold;

        // 生成数適正化：通常1〜3個、ホットスポット最大8個
        const baseCount = Math.floor(prng() * 3) + 1;
        const count = isHotspot ? Math.min(8, baseCount * 2 + Math.floor(centerProximity * 2)) : baseCount;

        // チャンク整数キー（32bit）
        const chunkIntKey = intKey !== null ? intKey : (((gx + 10) << 16) | (gy + 10));
        let consumedMask = this.consumedFoodBits.get(chunkIntKey) || 0;

        const list = [];
        const now = performance.now();

        // 未生成捕食キャッシュの期限切れ（60秒超）を安全に整理
        if (this.unprocessedPicks.length > 0) {
            for (let pIdx = this.unprocessedPicks.length - 1; pIdx >= 0; pIdx--) {
                if (now - this.unprocessedPicks[pIdx].time > 60000) {
                    this.unprocessedPicks.splice(pIdx, 1);
                }
            }
        }

        for (let i = 0; i < count; i++) {
            const randVal = prng();
            const largeProb = isHotspot ? 0.12 : 0.03 + centerProximity * 0.04;
            const medProb = isHotspot ? 0.35 : 0.14 + centerProximity * 0.08;

            let sizeCategory = 0; // 0: 小, 1: 中, 2: 大
            if (randVal < largeProb) {
                sizeCategory = 2;
            } else if (randVal < medProb) {
                sizeCategory = 1;
            }

            const x = gx * GRID_SIZE + prng() * GRID_SIZE;
            const y = gy * GRID_SIZE + prng() * GRID_SIZE;

            // =========================================================================
            // ★ 【消費済みビット判定（ゾンビ復活防止）】
            // =========================================================================
            if ((consumedMask & (1 << i)) !== 0) {
                if (sizeCategory === 2) {
                    prng(); prng();
                } else if (sizeCategory === 1) {
                    prng(); prng(); prng();
                } else {
                    prng(); prng(); prng();
                }
                continue;
            }

            // =========================================================================
            // ★ 【未生成チャンク捕食キャッシュとの照合・即時間引き】
            // =========================================================================
            let isEatenRemotely = false;
            const pickCount = this.unprocessedPicks.length;
            if (pickCount > 0) {
                for (let pIdx = pickCount - 1; pIdx >= 0; pIdx--) {
                    const pick = this.unprocessedPicks[pIdx];
                    const pdx = pick.x - x;
                    const pdy = pick.y - y;
                    if (pdx * pdx + pdy * pdy <= 324) { // 18px以内（18^2 = 324）
                        isEatenRemotely = true;
                        this.unprocessedPicks.splice(pIdx, 1);
                        this._recordConsumedBit(chunkIntKey, i);
                        consumedMask |= (1 << i);
                        break;
                    }
                }
            }

            if (isEatenRemotely) {
                if (sizeCategory === 2) {
                    prng(); prng();
                } else if (sizeCategory === 1) {
                    prng(); prng(); prng();
                } else {
                    prng(); prng(); prng();
                }
                continue;
            }

            if (sizeCategory === 2) {
                // 大サイズ餌（val 22〜42、白色コア＋淡黄色オーラ）
                list.push({
                    x: x,
                    y: y,
                    val: Math.floor(22 + prng() * 20 + centerProximity * 10),
                    size: 9.5 + prng() * 3.5,
                    isBig: true,
                    isLargeAura: true,
                    color: '#ffffff',
                    chunkIntKey: chunkIntKey,
                    foodIdx: i
                });
            } else if (sizeCategory === 1) {
                // 中サイズ餌（val 10〜20、カラーオーラ）
                list.push({
                    x: x,
                    y: y,
                    val: Math.floor(10 + prng() * 10),
                    size: 5.5 + prng() * 2.5,
                    isBig: true,
                    isLargeAura: false,
                    color: FOOD_COLORS[Math.floor(prng() * FOOD_COLORS.length)],
                    chunkIntKey: chunkIntKey,
                    foodIdx: i
                });
            } else {
                // 小サイズ餌（val 4〜6）
                list.push({
                    x: x,
                    y: y,
                    val: 4 + Math.floor(prng() * 3),
                    size: 3.0 + prng() * 1.5,
                    isBig: false,
                    isLargeAura: false,
                    color: FOOD_COLORS[Math.floor(prng() * FOOD_COLORS.length)],
                    chunkIntKey: chunkIntKey,
                    foodIdx: i
                });
            }
        }

        this.foodGrid.set(chunkIntKey, list);
    }

    /**
     * 撃破されたスネークの肉片ドロップ
     * =========================================================================
     * ★ 【超大型ボス撃破残骸の高密度凝縮（レイドボーナス化）】
     * 1. 撃破個数は最大38個を厳守（配列枠600件のパンク・描画負荷を完全防止）
     * 2. 総量は calcDeathDropTotal（22%・100〜2,000pt）の統一設計値とし、
     * 　 個数が頭打ちの分、1粒あたりの価値（val）と粒サイズ（size）を
     * 　 価値に応じて拡大する凝縮方式は維持する（size は最大18px）。
     * =========================================================================
     */
    spawnDeathDrop(snake) {
        const histLen = snake.historyLength || 0;
        const victimScore = Math.max(100, snake.score || 100);
        const now = performance.now();
        const margin = 20;

        let dropCount = 8 + Math.floor(Math.min(30, Math.sqrt(victimScore) * 0.32 + histLen * 0.22));
        dropCount = Math.max(8, Math.min(38, dropCount));

        // ★ 【還元率の全経路統一】（2026-12-22 監査 H1 対応）
        // 旧: ローカル生成だけ30%・上限15,000ptで、ホスト配布クラスタ（25%・2,500pt）等と
        // 乖離していた。設計値22%・上限2,000pt（calcDeathDropTotal）に全経路で統一。
        // 総量が小さくなった分、1粒あたりの凝縮（val・size の拡大式）はそのまま維持する。
        const totalDropVal = calcDeathDropTotal(victimScore);
        const baseValPerDrop = Math.max(12, Math.floor(totalDropVal / dropCount));

        // ★ 1粒あたりのサイズも価値に応じてダイナミック拡大（最大18px）
        const baseFoodSize = Math.max(6.5, Math.min(18.0, 5.8 + Math.pow(baseValPerDrop, 0.40) * 1.5));
        const victimSize = snake.size || 14;

        const localPlayer = (typeof window !== 'undefined' && window.localPlayerInstance) ? window.localPlayerInstance : null;
        const playerBodyRadius = (localPlayer && !localPlayer.isDead) ? localPlayer.size : 20;

        for (let i = 0; i < dropCount; i++) {
            let baseX = snake.x;
            let baseY = snake.y;

            if (histLen > 0) {
                const segIdx = Math.floor((i / dropCount) * histLen);
                const bufIdx = (snake.headIdx + segIdx) % 2048;
                const pt = snake.history[bufIdx];
                if (pt) {
                    baseX = pt.x;
                    baseY = pt.y;
                }
            }

            const blastAngle = (i / dropCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.38;
            const minClearDist = playerBodyRadius * 1.25 + victimSize * 0.9 + 18;
            const blastDist = minClearDist + Math.random() * 55;

            const dropX = Math.max(margin, Math.min(MAP_SIZE - margin, baseX + Math.cos(blastAngle) * blastDist));
            const dropY = Math.max(margin, Math.min(MAP_SIZE - margin, baseY + Math.sin(blastAngle) * blastDist));

            const finalVal = Math.floor(baseValPerDrop + (Math.random() - 0.5) * (baseValPerDrop * 0.35));
            const finalSize = Math.max(5.5, baseFoodSize + (Math.random() - 0.5) * 2.0);

            this.dropFoods.push({
                x: dropX,
                y: dropY,
                size: finalSize,
                val: Math.max(8, finalVal),
                isBig: true,
                isLargeAura: finalVal >= 25,
                color: snake.color,
                spawnTime: now
            });
        }

        // ★ 【肉片ドロップFIFOハードキャップ防護（MAX: 600件 ＆ 人間周辺保護間引き）】
        this.enforceDropFoodCap();

        for (let p = 0; p < 32; p++) {
            const pAngle = Math.random() * Math.PI * 2;
            const pSpeed = 3.0 + Math.random() * 9.0;
            this.particles.push(this._obtainParticle(
                snake.x,
                snake.y,
                Math.cos(pAngle) * pSpeed,
                Math.sin(pAngle) * pSpeed,
                1.0,
                snake.color
            ));
        }

        if (this.particles.length > MAX_PARTICLES) {
            const overflowCount = this.particles.length - MAX_PARTICLES;
            for (let i = 0; i < overflowCount; i++) {
                const oldParticle = this.particles[i];
                if (this.particlePool.length < MAX_PARTICLE_POOL) {
                    this.particlePool.push(oldParticle);
                }
            }
            this.particles.splice(0, overflowCount);
        }
    }

    /**
     * 肉片ドロップの保持上限（MAX_DROP_FOODS = 600）を強制する共通間引き
     * =========================================================================
     * ★ 【クラスタ受信経路の上限バイパス是正】（2026-12-22 監査 L5 対応）
     * 旧来この間引きは spawnDeathDrop 内にしかなく、通信で届いた撃破クラスタ
     * （net_handlers の onDropClusterSpawned）が直接 push する経路では上限を
     * 超えて滞留し得た。共通メソッド化し、外部からの追加後にも呼べるようにする。
     * 間引き規則は従来どおり「人間プレイヤー周辺（4,500px以内）は保護し、
     * 遠方から先に捨て、不足分は古い順に捨てる」。
     */
    enforceDropFoodCap() {
        if (this.dropFoods.length <= MAX_DROP_FOODS) return;

        const overflow = this.dropFoods.length - MAX_DROP_FOODS;
        const localPlayer = (typeof window !== 'undefined' && window.localPlayerInstance) ? window.localPlayerInstance : null;

        const humanCoords = [];
        if (localPlayer && !localPlayer.isDead) {
            humanCoords.push({ x: localPlayer.x, y: localPlayer.y });
        }
        if (typeof window !== 'undefined' && Array.isArray(window.allSnakesInstance)) {
            const allS = window.allSnakesInstance;
            for (let k = 0; k < allS.length; k++) {
                const s = allS[k];
                if (s && !s.isDead && s.isHumanPlayer && !s.isPlayer) {
                    humanCoords.push({ x: s.x, y: s.y });
                }
            }
        }

        const nearHumanLimitSq = 4500 * 4500;
        let removedCount = 0;

        if (humanCoords.length > 0) {
            for (let i = 0; i < this.dropFoods.length && removedCount < overflow; i++) {
                const f = this.dropFoods[i];
                let isNearAnyHuman = false;
                for (let h = 0; h < humanCoords.length; h++) {
                    const hCoord = humanCoords[h];
                    const dSq = (f.x - hCoord.x) ** 2 + (f.y - hCoord.y) ** 2;
                    if (dSq < nearHumanLimitSq) {
                        isNearAnyHuman = true;
                        break;
                    }
                }

                if (!isNearAnyHuman) {
                    this.dropFoods.splice(i, 1);
                    i--;
                    removedCount++;
                }
            }
        }

        if (removedCount < overflow) {
            this.dropFoods.splice(0, overflow - removedCount);
        }
    }

    /**
     * 餌の捕食判定（連続衝突判定CCD統合：高速ブースト移動時のすり抜けを完全防止）
     */
    checkFoodConsumption(snake, onEat) {
        const hx = snake.x;
        const hy = snake.y;
        const headR = snake.size;

        const prevHx = snake.prevX !== undefined ? snake.prevX : hx;
        const prevHy = snake.prevY !== undefined ? snake.prevY : hy;

        const segDx = hx - prevHx;
        const segDy = hy - prevHy;
        const segLenSq = segDx * segDx + segDy * segDy;

        const isRespawning = (snake.historyLength || 0) < 2;
        const canUseCCD = !isRespawning && segLenSq > 0.0001 && segLenSq <= MAX_CCD_DISPLACEMENT_SQ;

        const gx = Math.floor(hx / GRID_SIZE);
        const gy = Math.floor(hy / GRID_SIZE);

        let skipSmallProb = 0;
        if (headR > 22) {
            skipSmallProb = Math.min(0.85, (headR - 22) / 60 * 0.85);
        }

        // 1. チャンク餌
        for (let ox = -1; ox <= 1; ox++) {
            for (let oy = -1; oy <= 1; oy++) {
                const intKey = ((gx + ox + 10) << 16) | (gy + oy + 10);
                const list = this.foodGrid.get(intKey);
                if (!list) continue;

                for (let i = list.length - 1; i >= 0; i--) {
                    const f = list[i];

                    // ★ 【小餌スキップの決定論化】（2026-12-22 監査 L11 対応）
                    // 旧: 毎フレーム Math.random() で再抽選するため、頭が重なっている
                    // 数フレームのうちにほぼ確実に食べてしまい効果がなかったうえ、
                    // 端末ごとに結果が変わる非決定性を持ち込んでいた。
                    // 餌の座標ハッシュで固定判定し、全端末・全フレームで同じ結果にする。
                    if (!f.isBig && skipSmallProb > 0) {
                        const hash = (Math.imul(Math.floor(f.x), 73856093) ^ Math.imul(Math.floor(f.y), 19349663)) >>> 0;
                        if ((hash % 1000) / 1000 < skipSmallProb) {
                            continue;
                        }
                    }

                    const minDist = headR + f.size;
                    const minDistSq = minDist * minDist;

                    let hitDistSq = 0;
                    if (canUseCCD) {
                        const t = Math.max(0, Math.min(1, ((f.x - prevHx) * segDx + (f.y - prevHy) * segDy) / segLenSq));
                        const cdx = prevHx + t * segDx - f.x;
                        const cdy = prevHy + t * segDy - f.y;
                        hitDistSq = cdx * cdx + cdy * cdy;
                    } else {
                        const dx = hx - f.x;
                        const dy = hy - f.y;
                        hitDistSq = dx * dx + dy * dy;
                    }

                    if (hitDistSq < minDistSq) {
                        snake.addScore(f.val);

                        if (f.chunkIntKey !== undefined && f.foodIdx !== undefined) {
                            this._recordConsumedBit(f.chunkIntKey, f.foodIdx);
                        }

                        list[i] = list[list.length - 1];
                        list.pop();
                        if (onEat) onEat(snake, f, f.x, f.y);
                    }
                }
            }
        }

        // 2. 肉片ドロップ餌
        for (let i = this.dropFoods.length - 1; i >= 0; i--) {
            const f = this.dropFoods[i];
            const minDist = headR + f.size;
            const minDistSq = minDist * minDist;

            let hitDistSq = 0;
            if (canUseCCD) {
                const t = Math.max(0, Math.min(1, ((f.x - prevHx) * segDx + (f.y - prevHy) * segDy) / segLenSq));
                const cdx = prevHx + t * segDx - f.x;
                const cdy = prevHy + t * segDy - f.y;
                hitDistSq = cdx * cdx + cdy * cdy;
            } else {
                const dx = hx - f.x;
                const dy = hy - f.y;
                hitDistSq = dx * dx + dy * dy;
            }

            if (hitDistSq < minDistSq) {
                snake.addScore(f.val);
                this.dropFoods[i] = this.dropFoods[this.dropFoods.length - 1];
                this.dropFoods.pop();
                if (onEat) onEat(snake, f, f.x, f.y);
            }
        }
    }

    /**
     * 通信で他人が食べた餌を絶対座標 (x, y) から探し出して安全に消去する
     */
    removeFoodAt(x, y, searchRadius = 16) {
        const searchDistSq = searchRadius * searchRadius;

        // 1. ドロップ肉片を最優先で探索
        for (let i = this.dropFoods.length - 1; i >= 0; i--) {
            const f = this.dropFoods[i];
            const dx = f.x - x;
            const dy = f.y - y;
            if (dx * dx + dy * dy < searchDistSq) {
                this.dropFoods[i] = this.dropFoods[this.dropFoods.length - 1];
                this.dropFoods.pop();
                return true;
            }
        }

        // 2. チャンク餌の探索
        const gx = Math.floor(x / GRID_SIZE);
        const gy = Math.floor(y / GRID_SIZE);
        let foundInGeneratedChunk = false;

        for (let ox = -1; ox <= 1; ox++) {
            for (let oy = -1; oy <= 1; oy++) {
                const intKey = ((gx + ox + 10) << 16) | (gy + oy + 10);
                const list = this.foodGrid.get(intKey);
                if (!list) continue;

                for (let i = list.length - 1; i >= 0; i--) {
                    const f = list[i];
                    const dx = f.x - x;
                    const dy = f.y - y;
                    if (dx * dx + dy * dy < searchDistSq) {
                        if (f.chunkIntKey !== undefined && f.foodIdx !== undefined) {
                            this._recordConsumedBit(f.chunkIntKey, f.foodIdx);
                        }

                        list[i] = list[list.length - 1];
                        list.pop();
                        foundInGeneratedChunk = true;
                        return true;
                    }
                }
            }
        }

        if (!foundInGeneratedChunk) {
            this.unprocessedPicks.push({
                x: x,
                y: y,
                time: performance.now()
            });
            if (this.unprocessedPicks.length > MAX_UNPROCESSED_PICKS) {
                this.unprocessedPicks.shift();
            }
        }

        return false;
    }

    /**
     * パーティクル更新 ＆ 肉片寿命管理（全人間プレイヤー視界共有保護 30秒 / 僻地AI肉片 7秒）
     */
    updateParticles() {
        for (let i = this.particles.length - 1; i >= 0; i--) {
            const p = this.particles[i];
            p.x += p.vx;
            p.y += p.vy;
            p.life -= 0.04;
            if (p.life <= 0) {
                if (this.particlePool.length < MAX_PARTICLE_POOL) {
                    this.particlePool.push(p);
                }
                this.particles[i] = this.particles[this.particles.length - 1];
                this.particles.pop();
            }
        }

        const now = performance.now();
        const localPlayer = (typeof window !== 'undefined' && window.localPlayerInstance) ? window.localPlayerInstance : null;

        const humanCoords = [];
        if (localPlayer && !localPlayer.isDead) {
            humanCoords.push({ x: localPlayer.x, y: localPlayer.y });
        }
        if (typeof window !== 'undefined' && Array.isArray(window.allSnakesInstance)) {
            const allS = window.allSnakesInstance;
            for (let k = 0; k < allS.length; k++) {
                const s = allS[k];
                if (s && !s.isDead && s.isHumanPlayer && !s.isPlayer) {
                    humanCoords.push({ x: s.x, y: s.y });
                }
            }
        }

        const nearHumanLimitSq = 4500 * 4500;

        for (let i = this.dropFoods.length - 1; i >= 0; i--) {
            const f = this.dropFoods[i];
            if (!f.spawnTime) f.spawnTime = now;
            const ageMs = now - f.spawnTime;

            let isNearAnyHuman = false;
            for (let h = 0; h < humanCoords.length; h++) {
                const hCoord = humanCoords[h];
                const dSq = (f.x - hCoord.x) ** 2 + (f.y - hCoord.y) ** 2;
                if (dSq < nearHumanLimitSq) {
                    isNearAnyHuman = true;
                    break;
                }
            }

            const maxLifetimeMs = isNearAnyHuman ? 30000 : 7000;

            if (ageMs > maxLifetimeMs) {
                this.dropFoods[i] = this.dropFoods[this.dropFoods.length - 1];
                this.dropFoods.pop();
            }
        }
    }

    /**
     * ★ 美麗真円パルスオーラ描画 ＆ 高精度・階層的スマートLoD
     */
    draw(ctx, cameraX, cameraY, viewW, viewH, frameCount) {
        const minGx = Math.floor(cameraX / GRID_SIZE) - 1;
        const maxGx = Math.floor((cameraX + viewW) / GRID_SIZE) + 1;
        const minGy = Math.floor(cameraY / GRID_SIZE) - 1;
        const maxGy = Math.floor((cameraY + viewH) / GRID_SIZE) + 1;

        const scale = ctx.canvas.width / viewW;

        const isMidZoom = scale < 0.65 && scale >= 0.50;
        const isFarZoom = scale < 0.50 && scale >= 0.35;
        const isUltraZoom = scale < 0.35;

        for (const bucket of this.batchBuckets.values()) {
            bucket.length = 0;
        }
        this.bigAuraBuffer.length = 0;

        for (let gx = minGx; gx <= maxGx; gx++) {
            for (let gy = minGy; gy <= maxGy; gy++) {
                const intKey = ((gx + 10) << 16) | (gy + 10);
                const list = this.foodGrid.get(intKey);
                if (!list) continue;

                for (let i = 0; i < list.length; i++) {
                    const f = list[i];

                    if (f.isBig) {
                        const pulse = 1.0 + Math.sin(frameCount * 0.12 + f.x) * 0.24;
                        const minPixelRadius = Math.max(f.size, 4.0 / scale);
                        const auraSize = minPixelRadius * (f.isLargeAura ? 2.3 : 1.7) * pulse;
                        this.bigAuraBuffer.push(f.x, f.y, auraSize);

                        let bucket = this.batchBuckets.get(f.color);
                        if (!bucket) {
                            bucket = [];
                            this.batchBuckets.set(f.color, bucket);
                        }
                        bucket.push(f.x, f.y, Math.max(f.size, 2.8 / scale));
                    } else if (!isUltraZoom) {
                        const hash = (gx * 31 + gy * 17 + i) >>> 0;
                        if (isFarZoom) {
                            if ((hash % 4) !== 0) continue;
                        } else if (isMidZoom) {
                            if ((hash % 2) !== 0) continue;
                        }

                        let bucket = this.batchBuckets.get(f.color);
                        if (!bucket) {
                            bucket = [];
                            this.batchBuckets.set(f.color, bucket);
                        }
                        bucket.push(f.x, f.y, f.size);
                    }
                }
            }
        }

        for (let i = 0; i < this.dropFoods.length; i++) {
            const f = this.dropFoods[i];
            if (f.x < cameraX - 50 || f.x > cameraX + viewW + 50 || f.y < cameraY - 50 || f.y > cameraY + viewH + 50) continue;
            
            const pulse = 1.0 + Math.sin(frameCount * 0.18 + f.x) * 0.28;
            const minDropRadius = Math.max(f.size, 4.5 / scale);
            this.bigAuraBuffer.push(f.x, f.y, minDropRadius * 2.0 * pulse);

            let bucket = this.batchBuckets.get(f.color);
            if (!bucket) {
                bucket = [];
                this.batchBuckets.set(f.color, bucket);
            }
            bucket.push(f.x, f.y, Math.max(f.size, 3.0 / scale) * pulse);
        }

        const auraLen = this.bigAuraBuffer.length;
        if (auraLen > 0) {
            ctx.fillStyle = 'rgba(255, 255, 200, 0.36)';
            ctx.beginPath();
            for (let i = 0; i < auraLen; i += 3) {
                const ax = this.bigAuraBuffer[i];
                const ay = this.bigAuraBuffer[i + 1];
                const as = this.bigAuraBuffer[i + 2];

                ctx.moveTo(ax + as, ay);
                ctx.arc(ax, ay, as, 0, Math.PI * 2);
            }
            ctx.fill();
        }

        for (const [color, coords] of this.batchBuckets.entries()) {
            const len = coords.length;
            if (len === 0) continue;

            ctx.fillStyle = color;
            ctx.beginPath();
            for (let i = 0; i < len; i += 3) {
                const x = coords[i];
                const y = coords[i + 1];
                const size = coords[i + 2];
                
                ctx.moveTo(x + size, y);
                ctx.arc(x, y, size, 0, Math.PI * 2);
            }
            ctx.fill();
        }

        if (!isUltraZoom) {
            for (let i = 0; i < this.particles.length; i++) {
                const p = this.particles[i];
                ctx.fillStyle = p.color;
                ctx.globalAlpha = Math.max(0, p.life);
                ctx.beginPath();
                
                const pSize = 3.5 * p.life;
                ctx.arc(p.x, p.y, pSize, 0, Math.PI * 2);
                ctx.fill();
            }
            ctx.globalAlpha = 1.0;
        }
    }
}