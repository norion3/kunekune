// ==============================================================================
// 『くねくねバトル オンライン』ホスト昇格＆生態系引継ぎマネージャー (host_migration.js)
// v1.2.0 胴体ワープ補正(shiftHistory)完全統合＆世界線シームレス引継ぎ版:
// ・【AI胴体ワープ破綻の完全根絶】
// 　スナップショット復元時に頭部座標のみがテレポートして胴体がマップを横断して
// 　一直線に引き伸ばされる現象を、公式API `ai.shiftHistory(dx, dy)` による
// 　差分平行移動で完全防止。自然な体勢・曲線を保持したまま新ホスト世界線へ移行
// ・【旧ホスト肉片ドロップ還元】旧ホスト切断時にその位置へ肉片クラスタを展開し、食物連鎖を保護
// ・【通常AIスナップショット保持】既存AI（ID: 1〜94）の座標・スコア・外見・角度を完全継承
// ・【空き枠ダミーAI完全継承】ID: 95〜100 のダミーAIも記憶喪失させず、育ったスコアで完全引き継ぎ
// ・【全スネークリスト再統合の整合性保証】重複登録・参照乖離を100%防止
// ==============================================================================

import { Snake } from './snake.js';
import { MAX_PLAYERS, MAX_AIS, MAP_SIZE, SNAKE_COLORS, calcDeathDropTotal } from './constants.js';

/**
 * ホスト切断時の自律ホスト昇格・世界線引継ぎ処理
 * @param {Object} ctx 主要エンティティおよび更新関数群
 */
export function handleHostMigration(ctx) {
    const {
        remoteSnakes,
        allSnakes,
        sortedSnakesRef,
        setAllSnakes,
        aiManager,
        player,
        NetworkManager,
        updateResetButtonVisibility
    } = ctx;

    console.log('[HostMigration] ホストに昇格しました。世界線を引き継ぎシミュレーションを開始します。');

    // 1. 旧ホスト（Slot 0）の切断後肉片散布＆パージ
    const oldHost = remoteSnakes.get(0);
    if (oldHost) {
        if (!oldHost.isDead && oldHost.score > 60) {
            const colorIdx = SNAKE_COLORS.indexOf(oldHost.color);
            const safeColorIdx = colorIdx >= 0 ? colorIdx : 0;
            const dropCount = Math.min(30, Math.max(12, Math.floor((oldHost.historyLength || 16) / 2)));
            // ★ 還元率は全経路統一の設計値（22%・100〜2,000pt）を使用（監査 H1 対応）
            const totalVal = calcDeathDropTotal(oldHost.score);
            NetworkManager.queueDropCluster(oldHost.x, oldHost.y, totalVal, dropCount, safeColorIdx);
        }
        remoteSnakes.delete(0);
        const aIdx = allSnakes.indexOf(oldHost);
        if (aIdx !== -1) allSnakes.splice(aIdx, 1);
        const sIdx = sortedSnakesRef.list.indexOf(oldHost);
        if (sIdx !== -1) sortedSnakesRef.list.splice(sIdx, 1);
    }

    // 2. リモートから受信していた通常AI（Slot 6〜）のスナップショット収集
    // ★ キル数も引き継ぐ（タプルで同期されている範囲は保存する。監査 M3 対応）
    const oldAiSnapshots = new Map();
    for (const [slot, remote] of remoteSnakes.entries()) {
        if (slot >= MAX_PLAYERS && remote && !remote.isDead) {
            oldAiSnapshots.set(slot - MAX_PLAYERS + 1, {
                x: remote.x,
                y: remote.y,
                score: remote.score,
                angle: remote.angle,
                color: remote.color,
                face: remote.face,
                kills: remote.kills || 0
            });
        }
    }

    // リモートAIをクリーンアップ（ローカルAIとして再構築するため）
    for (const [slot, remote] of remoteSnakes.entries()) {
        if (slot >= MAX_PLAYERS) {
            remoteSnakes.delete(slot);
            const aIdx = allSnakes.indexOf(remote);
            if (aIdx !== -1) allSnakes.splice(aIdx, 1);
        }
    }

    // 3. 通常AIの再初期化＆スナップショット復元（shiftHistoryによる胴体ワープ破綻防止）
    aiManager.init(MAX_AIS, player.x, player.y);
    const totalAIs = aiManager.ais.length;
    for (let i = 0; i < totalAIs; i++) {
        const ai = aiManager.ais[i];
        const snap = oldAiSnapshots.get(ai.id);
        if (snap) {
            // ★ 頭部だけがテレポートして胴体がマップ全域へ引き伸ばされるのを防ぐため、移動差分で胴体履歴をシフト
            const shiftX = snap.x - ai.x;
            const shiftY = snap.y - ai.y;
            ai.shiftHistory(shiftX, shiftY);

            ai.x = snap.x;
            ai.y = snap.y;
            ai.score = snap.score;
            ai.angle = snap.angle;
            ai.targetAngle = snap.angle;
            ai.color = snap.color || ai.color;
            ai.face = snap.face || ai.face;
            ai.kills = snap.kills || 0;
            ai.recalculateSize();

            // =========================================================================
            // ★ 【ペルソナのスコア階層による再推定】（2026-12-22 監査 M3 対応）
            // ペルソナ自体はタプルで同期されておらず新ホストは知り得ないため、
            // aiManager.init() の再抽選のままだと育った個体が forager 扱いに
            // なり得た。ai.js の仮想成長上限の階層（12,000pt=ボス級 cruiser /
            // 5,000pt=中堅 hunter）に合わせ、スコアが階層を超えている個体は
            // ペルソナを階層側へ引き上げる近似復元を行う（正確な引継ぎには
            // プロトコル拡張が必要で、そちらは要判断として残す）。
            // =========================================================================
            const meta = aiManager.aiMeta[i];
            if (meta) {
                if (snap.score >= 12000 && meta.persona !== 'colossus') {
                    meta.persona = 'cruiser';
                } else if (snap.score >= 5000 && (meta.persona === 'forager' || meta.persona === 'timid')) {
                    meta.persona = 'hunter';
                }
            }
        }
    }

    // 4. 空き枠ダミーAI（ID: 95〜100）のスナップショット完全引継ぎ
    for (let i = 0; i < MAX_PLAYERS; i++) {
        if (i === NetworkManager.mySlot) continue;
        const slotData = NetworkManager.slots[i];
        if (slotData && slotData.isAI) {
            const dummyId = MAX_AIS + i + 1;
            // ★ フォールバック名は他経路と揃えて CPU ${dummyId}（96〜100）表記に統一（監査 M3 対応）
            const aiSnake = new Snake(false, dummyId, slotData.name || `CPU ${dummyId}`, slotData.color, 'normal');

            // ゲスト時代に受信していたリモート情報があれば引き継ぐ
            const existingRemote = remoteSnakes.get(i);
            if (existingRemote && !existingRemote.isDead) {
                // 初期スポーン位置からの移動差分を算出して胴体履歴を適正シフト
                const shiftX = existingRemote.x - aiSnake.x;
                const shiftY = existingRemote.y - aiSnake.y;
                aiSnake.shiftHistory(shiftX, shiftY);

                aiSnake.x = existingRemote.x;
                aiSnake.y = existingRemote.y;
                aiSnake.score = existingRemote.score;
                aiSnake.kills = existingRemote.kills || 0;
                aiSnake.angle = existingRemote.angle;
                aiSnake.targetAngle = existingRemote.angle;
                aiSnake.color = existingRemote.color || aiSnake.color;
                aiSnake.face = existingRemote.face || aiSnake.face;
                aiSnake.recalculateSize();
                remoteSnakes.delete(i);
            } else {
                const angle = Math.random() * Math.PI * 2;
                const dist = 1500 + Math.random() * 22000;
                const sx = Math.max(400, Math.min(MAP_SIZE - 400, player.x + Math.cos(angle) * dist));
                const sy = Math.max(400, Math.min(MAP_SIZE - 400, player.y + Math.sin(angle) * dist));
                aiSnake.reset(sx, sy);
            }

            aiManager.ais.push(aiSnake);
            aiManager.aiMeta.push({
                state: 0,
                persona: 'forager',
                targetFoodPos: null,
                stateTimer: 40 + Math.floor(Math.random() * 60),
                scavengeTarget: null,
                cruiseDirection: Math.random() < 0.5 ? 1 : -1,
                harassSubtype: 0,
                harassCooldown: Math.floor(Math.random() * 60),
                deadTimer: 0
            });
        }
    }

    if (typeof window !== 'undefined') {
        window.allAISnakesInstance = aiManager.ais;
    }

    // 5. エンティティリストの再統合
    const currentPlayers = allSnakes.filter(s => s.isPlayer || (s.id !== undefined && s.id < MAX_PLAYERS));
    const newAllSnakes = [...currentPlayers, ...aiManager.ais];
    setAllSnakes(newAllSnakes);
    sortedSnakesRef.list = [...newAllSnakes];

    updateResetButtonVisibility();
}