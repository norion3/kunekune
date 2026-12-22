// ==============================================================================
// 『くねくねバトル オンライン』Phase 7 マスター統合オーケストレーター (main.js)
// v56.0.0 ブースト音響・加速状態完全同期＆動的無効化版:
// ・【ブースト音響・加速状態完全同期制御】
// 　ブーストボタンを押し続けていても、スコアが60以下になって加速が強制解除された瞬間に
// 　ブースト音を即座に完全停止！音の制御トリガーを「指のタッチ判定」から
// 　「スネークの実加速状態（player.isBoosting）」へ完全同期させ、鳴りっぱなし問題を根本根絶
// ・【ブーストボタンの動的無効化監視連携維持】
// 　メインループ（gameLoop）内で毎フレーム player.score を監視し、
// 　ui_binder.js の updateBoostButtonState を呼び出してブーストボタンの有効/無効を制御。
// 　スコア60以下の際にボタンをグレーアウトさせるUI連携を確立
// ・【リーダーボード送信前の長大ネーム・絵文字安全クランプ（通信バジェット防護）維持】
// ・【待機室スロットでの長大ネームによるHOSTバッジ押し出し完全防止維持】
// ・【ホスト側 onAIKilledByGuest 内の重複 Danmaku.push 撤廃維持】
// ・【対人戦（PvP）撃破同報（broadcastKill）の被害者自己判定一本化維持】
// ・【リモート走者のバックステップ二重減算撤廃（他プレイヤー痙攣完全根絶）維持】
// ・【直近キル座標キャッシュ（recentlyKilledPositions）配備維持】
// ・【ゲストキルAIホスト即時確定RPC（sendAIKill）連携維持】
// ・【直近キルAIの遅延ゾンビ復活完全ブロックガード（recentlyKilledAISlots）維持】
// ・【ホスト端末側 onAIKilledByGuest 受信ハンドラ配備維持】
// ・【リモート人間走者の代理処刑完全遮断（クライアント自己判定主義）維持】
// ・【被害者スロット（victimSlot）送信の自機限定化維持】
// ・【リトライ時のカスタムカラー・顔の完全維持】
// ・【ホスト撃破肉片のローカルワールド生成完全復元維持】
// ・【新入室プレイヤーの身代わり即死（誤爆キル）完全根絶維持】
// ・【ゴーストAI視界保証同期の完全復元維持】
// ・【人間撃破判定の厳格化による誤チャット完全根絶維持】
// ・【リーダーボードパケットのリモート人間プレイヤースロット番号死守維持】
// ・【リモート追従ワープ判定閾値の適正化維持】250px（62,500）
// ・【ホスト端末側ランキング表示：人間プレイヤーはカスタムカラー / AIは白維持】
// ・【ホスト端末側ランキング非表示デッドロックの完全解消維持】
// ・【空き枠ダミーAIフォールバック名のCPU統一（名前重複完全根絶）維持】
// ・【待機室(マッチング画面)空き枠表記の統一維持】
// ・【撃破判定(isDead)の論理的矛盾完全解決維持】
// ・【リザルト画面強制消去の完全遮断維持】
// ・【外壁激突死のゲームオーバー連携維持】
// ・【リザルト画面表示例外完全防護維持】
// ・【被撃破宣告(onPlayerKilled)確実発火維持】
// ・【撃破重複判定多重発火完全根絶維持】
// ・【リザルト画面前の即時パケットフラッシュ維持】forceImmediateSync()
// ==============================================================================

import { injectStyles } from './style.js';
injectStyles();

import { mountDOM, EntryShield, updateLobbyGreeting } from './dom.js';
mountDOM();

import {
    MAP_SIZE,
    TOTAL_SNAKES,
    MAX_PLAYERS,
    MAX_AIS,
    SAFE_INSET_TOP_GRAVITY,
    SAFE_INSET_TOP_WEB,
    SNAKE_COLORS,
    calcDeathDropTotal,
    KILL_ABSORB_RATE
} from './constants.js';

import { Sound } from './audio.js';
import { InputManager } from './input.js';
import { HUDManager } from './hud.js';
import { Danmaku } from './danmaku.js';
import { Menu } from './menu.js';

import { Snake } from './snake.js';
import { SpatialCollisionEngine } from './combat.js';
import { WorldManager } from './world.js';
import { AIManager } from './ai.js';
import { CameraManager } from './camera.js';
import { NetworkManager } from './network.js';
import { NetBroadcaster } from './net_broadcaster.js';
import { initUIBindings, updateZoomButtonsState, updateBoostButtonState } from './ui_binder.js';
import { setupNetworkHandlers } from './net_handlers.js';
import { handleHostMigration } from './host_migration.js';
import { runBootSequence } from './boot.js';

// --- スコア表示用単位短縮ヘルパー（6桁フル表示 ＆ 7桁目から小数3桁固定 X.XXXM） ---
export function formatScore(val) {
    const s = Math.floor(val || 0);
    if (s >= 1000000) {
        return (s / 1000000).toFixed(3) + 'M';
    }
    return s.toLocaleString();
}

// --- ワールドリセットボタンの表示/非表示動的制御ヘルパー ---
export function updateResetButtonVisibility() {
    const btnReset = document.getElementById('btn-world-reset');
    if (!btnReset) return;

    const shouldShow = (gameState === 'playing') && (!NetworkManager || !NetworkManager.isMultiplayerActive);
    btnReset.style.display = shouldShow ? 'flex' : 'none';
}

// --- プラットフォーム環境検知 ---
export const PlatformDetector = {
    inGravity: false,
    hasAgentSDK: false,
    check() {
        this.hasAgentSDK = typeof window.AgentSDK !== 'undefined';
        this.inGravity = this.hasAgentSDK || (window.parent && window.parent !== window) || /gravity/i.test(navigator.userAgent);
    }
};
PlatformDetector.check();

function updateLayout() {
    const canvas = document.getElementById('game-canvas');
    if (!canvas) return;
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;

    const root = document.documentElement;
    if (PlatformDetector.inGravity) {
        root.style.setProperty('--safe-top', `${SAFE_INSET_TOP_GRAVITY}px`);
        root.style.setProperty('--safe-bottom', '24px');
    } else {
        root.style.setProperty('--safe-top', `${SAFE_INSET_TOP_WEB}px`);
        root.style.setProperty('--safe-bottom', '20px');
    }
}

let resizeDebounceTimer = null;
window.addEventListener('resize', () => {
    updateLayout();
    if (resizeDebounceTimer) clearTimeout(resizeDebounceTimer);
    resizeDebounceTimer = setTimeout(() => {
        updateLayout();
    }, 100);
});
updateLayout();

document.addEventListener('gesturestart', (e) => e.preventDefault(), { passive: false });
document.addEventListener('gesturechange', (e) => e.preventDefault(), { passive: false });
document.addEventListener('gestureend', (e) => e.preventDefault(), { passive: false });

const canvas = document.getElementById('game-canvas');
const ctx = canvas.getContext('2d', { alpha: false });

const input = new InputManager();
input.init(canvas, (isBoosting) => {
    // 物理的な指のタッチ解除時は即座に停止
    if (!isBoosting) {
        Sound.stopBoostSound();
    }
});

const hud = new HUDManager();
hud.init();

Danmaku.init();

const collisionEngine = new SpatialCollisionEngine();
const world = new WorldManager();
const aiManager = new AIManager();
const camera = new CameraManager();

window.currentWorldInstance = world;

let player = new Snake(true, 0, 'あなた', SNAKE_COLORS[0], 'normal');
let remoteSnakes = new Map();
let allSnakes = [];
let sortedSnakes = [];

let gameState = 'lobby'; 
window.currentGameState = gameState;

let gameStartTime = Date.now();
let frameCount = 0;
let animFrameId = null;
let lastFrameTime = Date.now();
let killerTargetSnake = null;

// ★ ゲスト端末での直近キルAI遅延ゾンビ復活ガード用キャッシュ (slot -> expireTime)
const recentlyKilledAISlots = new Map();

// ★ ゲスト端末での直近キル座標キャッシュ（ホストからの二重肉片クラスタ重複排除用: { x, y, expire }）
const recentlyKilledPositions = [];

/**
 * ホストから届いた撃破肉片クラスタが自機の直近キル（ローカル先行生成済み）であるかを照合するAPI
 */
if (typeof window !== 'undefined') {
    window.checkIsRecentLocalKill = function(x, y) {
        const now = performance.now();
        for (let i = recentlyKilledPositions.length - 1; i >= 0; i--) {
            const item = recentlyKilledPositions[i];
            if (now > item.expire) {
                recentlyKilledPositions.splice(i, 1);
                continue;
            }
            const dx = item.x - x;
            const dy = item.y - y;
            if (dx * dx + dy * dy < 90000) { // 半径300px以内（300^2 = 90,000）
                return true;
            }
        }
        return false;
    };
}

window.localPlayerInstance = player;
window.allAISnakesInstance = aiManager.ais;
window.allSnakesInstance = allSnakes;

export const UIController = {
    showLobby() {
        gameState = 'lobby';
        window.currentGameState = gameState;
        const lobby = document.getElementById('lobby-overlay');
        const waiting = document.getElementById('waiting-overlay');
        const over = document.getElementById('over-screen');
        const stats = document.getElementById('stats-box');

        if (lobby) lobby.style.display = 'flex';
        if (waiting) waiting.style.display = 'none';
        if (over) over.style.display = 'none';
        if (stats) stats.style.display = 'none';
        
        updateResetButtonVisibility();
        this.refreshLobbyGreeting();
    },

    showWaitingRoom(roomId) {
        if (gameState === 'playing') return;

        gameState = 'waiting';
        window.currentGameState = gameState;
        const lobby = document.getElementById('lobby-overlay');
        const waiting = document.getElementById('waiting-overlay');
        const over = document.getElementById('over-screen');
        const tag = document.getElementById('waiting-room-tag');
        const startBtn = document.getElementById('btn-waiting-start');

        if (lobby) lobby.style.display = 'none';
        if (waiting) waiting.style.display = 'flex';
        if (over) over.style.display = 'none';
        if (tag) tag.innerText = `ROOM #${String(roomId).slice(-5)}`;
        if (startBtn) startBtn.style.display = NetworkManager.isHost ? 'block' : 'none';
        
        updateResetButtonVisibility();
        this.updateWaitingMembersList();
    },

    showGame() {
        gameState = 'playing';
        window.currentGameState = gameState;
        const lobby = document.getElementById('lobby-overlay');
        const waiting = document.getElementById('waiting-overlay');
        const over = document.getElementById('over-screen');

        if (lobby) lobby.style.display = 'none';
        if (waiting) waiting.style.display = 'none';
        if (over) over.style.display = 'none';

        updateResetButtonVisibility();
    },

    refreshLobbyGreeting() {
        const resolvedName = (typeof window !== 'undefined' && window.GRAVITY_USER_NAME)
            ? window.GRAVITY_USER_NAME
            : (NetworkManager.myUser && NetworkManager.myUser.name !== 'あなた' ? NetworkManager.myUser.name : '');
        
        if (resolvedName) {
            updateLobbyGreeting(resolvedName);
            if (player) {
                player.name = resolvedName;
            }
        }
    },

    updateWaitingMembersList() {
        const listEl = document.getElementById('waiting-members-list');
        if (!listEl) return;
        listEl.innerHTML = NetworkManager.slots.slice(0, MAX_PLAYERS).map(s => {
            const isMe = s.slot === NetworkManager.mySlot;
            
            let isCurrentHost = false;
            if (!s.isAI) {
                if (isMe) {
                    isCurrentHost = Boolean(NetworkManager.isHost);
                } else if (s.isHost !== undefined) {
                    isCurrentHost = Boolean(s.isHost);
                } else {
                    isCurrentHost = (s.slot === 0 && !NetworkManager.isHost);
                }
            }

            const badgeText = isMe ? 'YOU' : (s.isAI ? '+' : `P${s.slot + 1}`);
            const displayName = s.isAI ? `プレイヤ ${s.slot + 1} (空き枠)` : (s.name || `プレイヤ ${s.slot + 1}`);

            // ★ 表示名・アイコンURLは他ユーザーの入力由来のため innerHTML 埋め込み前に
            // 必ずエスケープする（2026-12-22 監査 M4 対応。danmaku.js と扱いを統一）
            const safeDisplayName = Danmaku.escapeHTML(displayName);
            const safePortrait = s.portrait ? Danmaku.escapeHTML(s.portrait) : '';

            const avatarHtml = (s.portrait && !s.isAI)
                ? `<img src="${safePortrait}" alt="avatar" style="width: 24px; height: 24px; border-radius: 50%; object-fit: cover; border: 1.5px solid ${s.color};">`
                : `<div class="waiting-slot-badge" style="background-color: ${s.isAI ? 'rgba(56, 189, 248, 0.2)' : s.color}; border: 1.5px solid ${s.isAI ? 'rgba(56, 189, 248, 0.4)' : s.color}; color: ${s.isAI ? '#38bdf8' : '#ffffff'}; font-size: ${s.isAI ? '14px' : '10px'}; font-weight: 800;">${badgeText}</div>`;

            return `
                <div class="waiting-slot" style="${s.isAI ? 'opacity: 0.65;' : ''}">
                    <div class="waiting-slot-left" style="min-width: 0; flex: 1; overflow: hidden;">
                        ${avatarHtml}
                        <div class="waiting-slot-name" style="color: ${s.isAI ? '#94a3b8' : '#ffffff'}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${safeDisplayName} ${isMe ? '(あなた)' : ''}</div>
                    </div>
                    ${isCurrentHost ? '<div class="waiting-slot-host" style="flex-shrink: 0;">HOST</div>' : ''}
                </div>
            `;
        }).join('');
    }
};

if (typeof window !== 'undefined') {
    window.UIController = UIController;
}

/**
 * ゲームセッションの初期化＆開始
 * @param {boolean} [isRespawn=false] リスポーンフラグ
 * @param {boolean} [isExplicitRetry=false] ユーザーの手動リトライボタン押下による明示的な再開フラグ
 */
export function initGame(isRespawn = false, isExplicitRetry = false) {
    const overScreenEl = document.getElementById('over-screen');
    const isModalVisible = overScreenEl && overScreenEl.style.display === 'flex';

    if ((gameState === 'gameover' || isModalVisible) && !isExplicitRetry) {
        console.warn('[initGame] リザルト画面表示中のため、外部パケットや自動同期による再開を物理遮断します。');
        return;
    }

    if (!isRespawn && animFrameId) {
        cancelAnimationFrame(animFrameId);
        animFrameId = null;
    }

    UIController.showGame();

    gameStartTime = Date.now();
    frameCount = 0;
    lastFrameTime = Date.now();
    killerTargetSnake = null;
    recentlyKilledAISlots.clear();
    recentlyKilledPositions.length = 0;

    const spawnX = MAP_SIZE / 2 + (Math.random() - 0.5) * 8000;
    const spawnY = MAP_SIZE / 2 + (Math.random() - 0.5) * 8000;
    player.reset(spawnX, spawnY);
    player._hasBeenKilled = false;
    camera.reset(spawnX, spawnY);

    const resolvedPlayerName = (typeof window !== 'undefined' && window.GRAVITY_USER_NAME)
        ? window.GRAVITY_USER_NAME
        : (NetworkManager.myUser && NetworkManager.myUser.name !== 'あなた' ? NetworkManager.myUser.name : 'あなた');

    player.name = resolvedPlayerName;

    const customColor = (Menu && Menu.selectedColor) 
        ? Menu.selectedColor 
        : (player.color || SNAKE_COLORS[NetworkManager.mySlot % SNAKE_COLORS.length]);
    const customFace = (Menu && Menu.selectedFace) 
        ? Menu.selectedFace 
        : (player.face || 'normal');

    player.color = customColor;
    player.face = customFace;
    player.id = NetworkManager.mySlot;

    if (NetworkManager.slots && NetworkManager.slots[NetworkManager.mySlot]) {
        NetworkManager.slots[NetworkManager.mySlot].color = customColor;
        NetworkManager.slots[NetworkManager.mySlot].face = customFace;
    }

    if (!NetworkManager.isMultiplayerActive) {
        NetworkManager.slots[0].userId = NetworkManager.myUser.user_id;
        NetworkManager.slots[0].name = resolvedPlayerName;
        NetworkManager.slots[0].portrait = NetworkManager.myUser.portrait || '';
        NetworkManager.slots[0].isAI = false;
        NetworkManager.slots[0].color = customColor;
        NetworkManager.slots[0].face = customFace;
    }

    // ★ 【リスタート時の残留キュー・弾幕パージ】（2026-12-22 監査 L14 対応／
    // 2026-12-22 デバッグで適用範囲を是正）
    // 前試合の取得/ドロップイベントが新試合開始直後に送信され、新ワールドの
    // 同座標の餌を消す経路と、前試合の弾幕が残る経路を塞ぐ。
    // ※ 当初このパージは下の !isRespawn（フル初期化）ブロック内にあったため、
    // リトライ（initGame(true, true) = リスポーン経路）では実行されず、弾幕と
    // 保留キューが前試合から残り続けた。パージはワールド再生成を伴わない軽い
    // 処理なので、フル初期化・リスポーンの全経路で必ず実行する。
    // ※ purge() は送信インターバルまで止めるため、ここではキュー専用の
    // purgePendingQueues() を使う（同期は止めない）。
    if (typeof NetBroadcaster !== 'undefined' && typeof NetBroadcaster.purgePendingQueues === 'function') {
        NetBroadcaster.purgePendingQueues();
    }
    if (typeof Danmaku !== 'undefined' && typeof Danmaku.clear === 'function') {
        Danmaku.clear();
    }

    if (!isRespawn) {
        // ★ 【ソロ時のワールドシード多様化】（2026-12-22 監査 L9 対応）
        // シードはルーム作成時にだけランダム化され、ソロでは既定値 12345678 の
        // ままで毎回同じ餌配置になっていた。ソロのフル初期化時に限り再抽選する
        // （マルチ時はホスト同期が前提のため一切触らない）。
        if (!NetworkManager.isMultiplayerActive) {
            NetworkManager.currentSeed = Math.floor(Math.random() * 90000000) + 10000000;
        }

        remoteSnakes.clear();
        world.clear();
        collisionEngine.clear();

        // （残留キュー・弾幕のパージは initGame 冒頭の全経路共通処理へ移動済み）

        allSnakes.length = 0;
        allSnakes.push(player);

        const isGuest = NetworkManager.isMultiplayerActive && !NetworkManager.isHost;
        if (!isGuest) {
            aiManager.init(MAX_AIS, player.x, player.y);

            for (let i = 0; i < MAX_PLAYERS; i++) {
                if (i === NetworkManager.mySlot) continue;
                const slotData = NetworkManager.slots[i];
                if (slotData && slotData.isAI) {
                    const dummyId = MAX_AIS + i + 1;
                    const dummyName = (slotData.name && slotData.name.startsWith('CPU ')) ? slotData.name : `CPU ${dummyId}`;
                    const aiSnake = new Snake(false, dummyId, dummyName, slotData.color, 'normal');
                    const angle = Math.random() * Math.PI * 2;
                    const dist = 1500 + Math.random() * 22000;
                    const sx = Math.max(400, Math.min(MAP_SIZE - 400, player.x + Math.cos(angle) * dist));
                    const sy = Math.max(400, Math.min(MAP_SIZE - 400, player.y + Math.sin(angle) * dist));
                    aiSnake.reset(sx, sy);
                    aiSnake._hasBeenKilled = false;
                    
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

            window.allAISnakesInstance = aiManager.ais;
            allSnakes.push(...aiManager.ais);
        } else {
            aiManager.ais = [];
            window.allAISnakesInstance = [];
        }

        sortedSnakes = [...allSnakes];
        window.allSnakesInstance = allSnakes;
        Menu.updateParticipants(NetworkManager.slots.filter(s => !s.isAI));
        updateZoomButtonsState(input.zoomMultiplier);
        
        animFrameId = requestAnimationFrame(gameLoop);
    } else {
        if (!allSnakes.includes(player)) {
            allSnakes.unshift(player);
        }
        sortedSnakes = [...allSnakes];
        window.allSnakesInstance = allSnakes;
    }

    if (!animFrameId) {
        animFrameId = requestAnimationFrame(gameLoop);
    }

    updateResetButtonVisibility();
}

if (typeof window !== 'undefined') {
    window.initGameInstance = initGame;
}

setupNetworkHandlers({
    remoteSnakes,
    allSnakes,
    getSortedSnakes: () => sortedSnakes,
    setSortedSnakes: (list) => { sortedSnakes = list; },
    world,
    initGame
});

NetworkManager.setCallbacks({
    onHostPromoted() {
        handleHostMigration({
            remoteSnakes,
            allSnakes,
            sortedSnakesRef: {
                get list() { return sortedSnakes; },
                set list(v) { sortedSnakes = v; }
            },
            setAllSnakes: (list) => {
                allSnakes.length = 0;
                allSnakes.push(...list);
                window.allSnakesInstance = allSnakes;
            },
            aiManager,
            player,
            NetworkManager,
            updateResetButtonVisibility
        });
    },

    onSurrenderedAsHost() {
        console.warn('[HostMigration] ゲストへサレンダーしたため、ローカルAIシミュレーションを破棄しリモート同期に戻します。');
        aiManager.ais = [];
        aiManager.aiMeta = [];
        window.allAISnakesInstance = [];
        const currentRemotes = Array.from(remoteSnakes.values());
        allSnakes.length = 0;
        allSnakes.push(player, ...currentRemotes);
        sortedSnakes = [...allSnakes];
        window.allSnakesInstance = allSnakes;

        updateResetButtonVisibility();
    },

    onUserExited(slotIdx) {
        const remote = remoteSnakes.get(slotIdx);
        if (remote) {
            remoteSnakes.delete(slotIdx);
            const aIdx = allSnakes.indexOf(remote);
            if (aIdx !== -1) allSnakes.splice(aIdx, 1);
            const sIdx = sortedSnakes.indexOf(remote);
            if (sIdx !== -1) sortedSnakes.splice(sIdx, 1);
        }

        if (NetworkManager.isHost && NetworkManager.isMultiplayerActive && slotIdx < MAX_PLAYERS && slotIdx !== NetworkManager.mySlot) {
            const dummyId = MAX_AIS + slotIdx + 1;
            const existingFake = allSnakes.find(s => !s.isPlayer && s.id === dummyId);
            if (!existingFake) {
                const slotData = NetworkManager.slots[slotIdx];
                const aiColor = (slotData && slotData.color) ? slotData.color : SNAKE_COLORS[slotIdx % SNAKE_COLORS.length];
                const aiName = (slotData && slotData.name && slotData.name.startsWith('CPU ')) ? slotData.name : `CPU ${dummyId}`;
                
                const newDummyAI = new Snake(false, dummyId, aiName, aiColor, 'normal');
                const angle = Math.random() * Math.PI * 2;
                const dist = 2500 + Math.random() * 15000;
                const sx = Math.max(400, Math.min(MAP_SIZE - 400, player.x + Math.cos(angle) * dist));
                const sy = Math.max(400, Math.min(MAP_SIZE - 400, player.y + Math.sin(angle) * dist));
                newDummyAI.reset(sx, sy);
                newDummyAI._hasBeenKilled = false;

                aiManager.ais.push(newDummyAI);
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

                if (!allSnakes.includes(newDummyAI)) {
                    allSnakes.push(newDummyAI);
                }
                sortedSnakes = [...allSnakes];
                window.allAISnakesInstance = aiManager.ais;
                window.allSnakesInstance = allSnakes;
            }
        }
    },

    onWorldPurged() {
        remoteSnakes.clear();
        recentlyKilledAISlots.clear();
        recentlyKilledPositions.length = 0;
        if (allSnakes && player) {
            allSnakes.length = 0;
            allSnakes.push(player, ...(aiManager && Array.isArray(aiManager.ais) ? aiManager.ais : []));
            sortedSnakes = [...allSnakes];
            window.allSnakesInstance = allSnakes;
        }
    },

    // =========================================================================
    // ★ 【相手端末からの被撃破宣告(onPlayerKilled)受信ハンドラ】
    // =========================================================================
    onPlayerKilled(killerName) {
        if (gameState !== 'gameover') {
            console.warn(`[Sync] 相手端末からの死亡通告を受信: キラー「${killerName || '敵スネーク'}」により撃破確定。リトライ画面を表示します。`);
            handleGameOver({ name: killerName || '敵スネーク', isDead: false });
        }
    },

    // =========================================================================
    // ★ 【ゲスト端末によるAI撃破確定ハンドラ（ホスト専用）】
    // =========================================================================
    onAIKilledByGuest(aiSlot, killerName) {
        if (!NetworkManager.isHost || !NetworkManager.isMultiplayerActive) return;

        let targetAI = null;
        if (aiSlot < MAX_PLAYERS) {
            const dummyId = MAX_AIS + aiSlot + 1;
            targetAI = allSnakes.find(s => !s.isPlayer && s.id === dummyId);
        } else {
            const originalId = aiSlot - MAX_PLAYERS + 1;
            targetAI = aiManager.ais.find(s => s.id === originalId);
        }

        if (targetAI && !targetAI.isDead) {
            console.log(`[HostSync] ゲスト「${killerName}」によるAI撃破確定を受信: ${targetAI.name} (Slot: ${aiSlot}) を即死処理します`);
            targetAI.die();
            targetAI._hasBeenKilled = true;
            world.spawnDeathDrop(targetAI);

            const colorIdx = SNAKE_COLORS.indexOf(targetAI.color);
            const safeColorIdx = colorIdx >= 0 ? colorIdx : 0;
            const dropCount = Math.min(30, Math.max(10, Math.floor((targetAI.historyLength || 16) / 2)));
            // ★ 還元率は全経路統一の設計値（22%・100〜2,000pt）を使用（監査 H1 対応）
            const totalVal = calcDeathDropTotal(targetAI.score);

            NetworkManager.queueDropCluster(
                targetAI.x,
                targetAI.y,
                totalVal,
                dropCount,
                safeColorIdx
            );
        }
    }
});

initUIBindings({
    input,
    hud,
    Sound,
    NetworkManager,
    initGame,
    UIController,
    EntryShield,
    getPlayer: () => player
});

function handleGameOver(killer) {
    if (gameState === 'gameover') return;

    gameState = 'gameover';
    window.currentGameState = gameState;
    player.isDead = true;
    player._hasBeenKilled = true;
    Sound.stopBoostSound();
    Sound.playCrash();

    // =========================================================================
    // ★ 【リザルト画面前の即時パケットフラッシュ】
    // =========================================================================
    if (NetworkManager && NetworkManager.isMultiplayerActive) {
        NetworkManager.forceImmediateSync();
    }

    updateResetButtonVisibility();

    killerTargetSnake = (killer && !killer.isDead) ? killer : null;
    camera.spectatorCamX = player.x;
    camera.spectatorCamY = player.y;

    const finalScore = Math.floor(player.score || 0);

    try {
        if (window.parent && window.parent !== window) {
            window.parent.postMessage({
                type: 'gameOver',
                score: finalScore
            }, '*');
            console.log(`[Score] Auto submitted score to GRAVITY: ${finalScore}`);
        }
    } catch (err) {
        console.warn('Auto score submission error:', err);
    }

    const overScreen = document.getElementById('over-screen');
    if (!overScreen) return;

    try {
        // ★ 順位算出はホスト配信のスロット別順位と揃え、死亡中の個体を除外する（監査 L8 対応）
        const higherCount = allSnakes.filter(s => s && s !== player && !s.isDead && (s.score || 0) > finalScore).length;
        const exactRank = higherCount + 1;
        const duration = Math.floor((Date.now() - gameStartTime) / 1000);

        const elRank = document.getElementById('res-rank');
        if (elRank) elRank.innerText = `${exactRank} 位`;

        const elScore = document.getElementById('res-score');
        if (elScore) elScore.innerText = formatScore(finalScore);

        const elKills = document.getElementById('res-kills');
        if (elKills) elKills.innerText = player.kills || 0;

        const elTime = document.getElementById('res-time');
        if (elTime) elTime.innerText = `${duration} 秒`;

        const elSize = document.getElementById('res-size');
        if (elSize) elSize.innerText = Math.floor(player.size || 0);
    } catch (calcErr) {
        console.warn('[GameOver] Stats calculation fallback:', calcErr);
    }

    overScreen.style.display = 'flex';
}

function gameLoop() {
    animFrameId = requestAnimationFrame(gameLoop);
    frameCount++;

    const now = Date.now();
    const dtSec = Math.min(Math.max((now - lastFrameTime) / 1000, 0.001), 0.1);
    lastFrameTime = now;

    if (gameState === 'playing' || gameState === 'gameover') {
        if (gameState === 'playing' && !player.isDead) {
            let inputAngle = null;
            if (input.active && (input.x !== 0 || input.y !== 0)) {
                inputAngle = Math.atan2(input.y, input.x);
            }
            player.updatePhysics(dtSec, inputAngle, input.boost);

            // =========================================================================
            // ★ 【ブースト音響・加速状態完全同期制御】
            // 押し続けていてもスコアが60以下になってブーストが強制解除された瞬間に
            // 音を即時停止。逆にブーストが成立している時のみ確実に音を発音する。
            // =========================================================================
            if (player.isBoosting) {
                Sound.startBoostSound();
            } else {
                Sound.stopBoostSound();
            }

            // =========================================================================
            // ★ 【ブーストボタンの動的無効化監視】
            // 毎フレーム自機のスコアを監視し、60以下の場合はブーストボタンをグレーアウト無効化。
            // 内部の状態キャッシュによりDOMアクセスは最小限に抑えられ、FPSへの負荷はゼロ。
            // =========================================================================
            updateBoostButtonState(player.score);

            if (player.isDead) {
                handleGameOver({ name: '外壁 (MAP境界)', isDead: false });
            }
        }

        remoteSnakes.forEach((remote, slotIdx) => {
            const killExpire = recentlyKilledAISlots.get(slotIdx);
            if (killExpire) {
                if (performance.now() < killExpire) {
                    remote.isDead = true;
                    remote.invulnerableTimer = 0;
                } else {
                    recentlyKilledAISlots.delete(slotIdx);
                }
            }

            if (remote.isDead) return;

            if (NetworkManager.isMultiplayerActive) {
                if (slotIdx < MAX_PLAYERS) {
                    const isHostSlot = (slotIdx === 0);
                    const slotData = NetworkManager.slots[slotIdx];
                    
                    if (!isHostSlot && (!slotData || slotData.isAI)) {
                        console.warn(`[Sync] 退出検知: スロット ${slotIdx} の残留エンティティをパージ`);
                        remoteSnakes.delete(slotIdx);
                        const aIdx = allSnakes.indexOf(remote);
                        if (aIdx !== -1) allSnakes.splice(aIdx, 1);
                        const sIdx = sortedSnakes.indexOf(remote);
                        if (sIdx !== -1) sortedSnakes.splice(sIdx, 1);
                        return;
                    }
                }
            }

            const timeSinceLastPacket = performance.now() - (remote.lastPacketTime || performance.now());
            // ★ 【AI代理のパケット飢餓による誤死亡の是正】（2026-12-22 監査 M5 対応）
            // ホストのAIタプル送信はローテーション制（94体を巡回）で、遠方・低スコアの
            // AIは5秒を超えて無送信になり得る。人間（10Hz自己送信）は従来どおり5秒、
            // AI代理はローテーション周期より十分長い12秒に延長する。
            const packetTimeoutMs = (slotIdx >= MAX_PLAYERS) ? 12000 : 5000;
            if (timeSinceLastPacket > packetTimeoutMs) {
                remote.die();
                return;
            }

            // =========================================================================
            // ★ 【リモート走者位置更新：バックステップ二重減算の撤廃】
            // =========================================================================
            if (remote.targetNetX !== undefined && remote.targetNetY !== undefined) {
                const timeScale = Math.max(0.1, Math.min(3.0, dtSec * 60));
                
                remote.targetNetX += Math.cos(remote.targetAngle) * (remote.speed * timeScale);
                remote.targetNetY += Math.sin(remote.targetAngle) * (remote.speed * timeScale);

                const distSq = (remote.targetNetX - remote.x) ** 2 + (remote.targetNetY - remote.y) ** 2;
                
                if (distSq > 62500) {
                    const shiftX = remote.targetNetX - remote.x;
                    const shiftY = remote.targetNetY - remote.y;
                    
                    remote.shiftHistory(shiftX, shiftY);
                    remote.x = remote.targetNetX;
                    remote.y = remote.targetNetY;
                } else {
                    const lerpFactor = 1.0 - Math.exp(-15.0 * dtSec);
                    remote.x += (remote.targetNetX - remote.x) * lerpFactor;
                    remote.y += (remote.targetNetY - remote.y) * lerpFactor;
                }
            }
            
            remote.updatePhysics(dtSec, remote.targetAngle, remote.isBoosting);
        });

        if (NetworkManager.isMultiplayerActive) {
            remoteSnakes.forEach((remote) => {
                if (!remote.isDead && !allSnakes.includes(remote)) {
                    allSnakes.push(remote);
                }
            });
        }

        if (!NetworkManager.isMultiplayerActive || NetworkManager.isHost) {
            if (NetworkManager.isHost && NetworkManager.isMultiplayerActive) {
                for (let sIdx = 1; sIdx < MAX_PLAYERS; sIdx++) {
                    const slotData = NetworkManager.slots[sIdx];
                    if (slotData && !slotData.isAI) {
                        const dummyId = MAX_AIS + sIdx + 1;
                        const fakeIdx = allSnakes.findIndex(s => !s.isPlayer && s.id === dummyId);
                        if (fakeIdx !== -1) {
                            allSnakes.splice(fakeIdx, 1);
                        }
                        const aiManagerIdx = aiManager.ais.findIndex(s => s.id === dummyId);
                        if (aiManagerIdx !== -1) {
                            aiManager.ais.splice(aiManagerIdx, 1);
                            aiManager.aiMeta.splice(aiManagerIdx, 1);
                        }

                        const realRemote = remoteSnakes.get(sIdx);
                        if (realRemote && !allSnakes.includes(realRemote)) {
                            allSnakes.push(realRemote);
                        }
                    }
                }
            }

            aiManager.update(player, allSnakes, frameCount, dtSec);
        }

        camera.update(player, killerTargetSnake, input.zoomMultiplier, dtSec);
        const camCenter = camera.getCenter(player);

        const viewW = canvas.width / camera.scale;
        const viewH = canvas.height / camera.scale;
        const viewRange = Math.max(viewW, viewH) * 1.5;

        for (let i = 0; i < allSnakes.length; i++) {
            const s = allSnakes[i];
            if (s === player && !player.isDead) continue;
            const dx = s.x - camCenter.x;
            const dy = s.y - camCenter.y;
            s.isVisible = (dx * dx + dy * dy) < (viewRange * viewRange);
        }

        // =========================================================================
        // ★ 【捕食アクティブ判定の分離】（2026-12-22 監査 H2 対応）
        // 旧: 捕食判定は自端末カメラの可視（isVisible）基準だったため、ホスト端末では
        // 「ゲストの近くにいるがホストのカメラ外のAI」が実食できず仮想成長もされず停滞し、
        // ゲスト端末では代理AIがローカルで餌を食べてホストの世界と乖離していた。
        // 新: 描画用の isVisible とは別に、捕食用の isFoodActive を算出する。
        // ・ホスト／ソロ: 自カメラ圏内 OR いずれかの人間プレイヤーの視界圏内なら実食可
        // ・ゲスト: 代理（他者・AI）の実食は行わず、自機のみ。代理の捕食はホストからの
        // 　取得イベント（pk → removeFoodAt）で反映される
        // =========================================================================
        const isGuestTerm = NetworkManager.isMultiplayerActive && !NetworkManager.isHost;
        if (!isGuestTerm) {
            const humanAnchors = [player];
            remoteSnakes.forEach((remote) => {
                if (remote && remote.isHumanPlayer && !remote.isDead) {
                    humanAnchors.push(remote);
                }
            });
            const viewRangeSq = viewRange * viewRange;
            for (let i = 0; i < allSnakes.length; i++) {
                const s = allSnakes[i];
                if (s.isVisible) {
                    s.isFoodActive = true;
                    continue;
                }
                let active = false;
                for (let h = 0; h < humanAnchors.length; h++) {
                    const anchor = humanAnchors[h];
                    if (s === anchor) { active = true; break; }
                    const adx = s.x - anchor.x;
                    const ady = s.y - anchor.y;
                    if ((adx * adx + ady * ady) < viewRangeSq) { active = true; break; }
                }
                s.isFoodActive = active;
            }
        }

        world.updateChunks(camCenter.x, camCenter.y, viewRange);
        world.updateParticles();

        for (let i = 0; i < allSnakes.length; i++) {
            const s = allSnakes[i];
            if (s.isDead) continue;
            if (isGuestTerm) {
                // ゲスト端末では代理の実食（リスト書き換え）を一切行わない
                if (!s.isPlayer) continue;
            } else if (!s.isFoodActive) {
                continue;
            }

            world.checkFoodConsumption(s, (eater, food, x, y) => {
                if (eater.isPlayer) {
                    if (food.isBig) Sound.playEatBig();
                    else Sound.playEatSmall();

                    if (x !== undefined && y !== undefined) {
                        NetworkManager.queueFoodPick(x, y);
                    }
                }
            });
        }

        collisionEngine.registerBodies(allSnakes);
        collisionEngine.checkHeadCollisions(allSnakes, (killer, victim) => {
            if (!victim || victim._hasBeenKilled) {
                return;
            }

            const isVictimRemoteHuman = Boolean(victim.isHumanPlayer && !victim.isPlayer);
            if (NetworkManager.isMultiplayerActive && isVictimRemoteHuman) {
                return;
            }

            victim._hasBeenKilled = true;

            const isGuestLocalKill = NetworkManager.isMultiplayerActive && !NetworkManager.isHost && killer && killer.isPlayer;
            if (NetworkManager.isMultiplayerActive && !NetworkManager.isHost && !victim.isPlayer && !isGuestLocalKill) {
                return;
            }

            // =========================================================================
            // ★ 【撃破肉片ドロップ ＆ ゲストキル座標キャッシュ登録】
            // =========================================================================
            if (!NetworkManager.isMultiplayerActive) {
                world.spawnDeathDrop(victim);
            } else if (NetworkManager.isHost) {
                world.spawnDeathDrop(victim);

                const colorIdx = SNAKE_COLORS.indexOf(victim.color);
                const safeColorIdx = colorIdx >= 0 ? colorIdx : 0;
                const dropCount = Math.min(30, Math.max(10, Math.floor((victim.historyLength || 16) / 2)));
                // ★ 還元率は全経路統一の設計値（22%・100〜2,000pt）を使用（監査 H1 対応）
                const totalVal = calcDeathDropTotal(victim.score);

                NetworkManager.queueDropCluster(
                    victim.x,
                    victim.y,
                    totalVal,
                    dropCount,
                    safeColorIdx
                );
            } else if (isGuestLocalKill) {
                world.spawnDeathDrop(victim); // ゲスト自機キルの先行ローカルドロップ！

                // 直近キル座標をキャッシュへ記録（1.8秒間保持し、ホストからの重複クラスタを破棄）
                recentlyKilledPositions.push({
                    x: victim.x,
                    y: victim.y,
                    expire: performance.now() + 1800
                });

                if (victim.id !== undefined) {
                    recentlyKilledAISlots.set(victim.id, performance.now() + 3000);
                    if (typeof NetworkManager.sendAIKill === 'function') {
                        NetworkManager.sendAIKill(victim.id, killer.name);
                    }
                }
            }

            if (killer && !killer.isDead) {
                // ★ 【キル報酬の二重取り是正】（2026-12-22 監査 M2 対応）
                // 旧: 吸収 max(120, 18%) ＋ 肉片30% で、被害者100ptでも220pt超が
                // キラー周辺に無から生まれていた。新: 吸収18%（最低保証なし）＋
                // 肉片22% ＝ 合計40%に収め、最低保証は肉片側の設計クランプ
                // （100pt）のみとする。
                const absorbedScore = Math.floor(victim.score * KILL_ABSORB_RATE);
                killer.addScore(absorbedScore);

                const isKillerHuman = Boolean(killer.isPlayer || killer.isHumanPlayer === true);
                const isVictimHuman = Boolean(victim.isPlayer || victim.isHumanPlayer === true);

                if (isKillerHuman || isVictimHuman) {
                    const killColor = killer.color || '#ff3366';

                    // =========================================================================
                    // ★ 【撃破同報の多重発火防止：被撃破側（自己判定）一本化】
                    // =========================================================================
                    const shouldBroadcast = NetworkManager.isMultiplayerActive && 
                        typeof NetworkManager.broadcastKill === 'function' &&
                        (victim.isPlayer || !isVictimHuman);

                    if (shouldBroadcast) {
                        let victimSlot = victim.isPlayer ? NetworkManager.mySlot : null;
                        NetworkManager.broadcastKill(killer.name, victim.name, killColor, victimSlot !== null ? Number(victimSlot) : null);
                    }

                    // 弾幕表示：自機が被害者、または自機がAIを倒したローカル先行時のみ即時表示（PvPの他者通知はKILL_ALERT経由）
                    if (!NetworkManager.isMultiplayerActive || victim.isPlayer || (killer.isPlayer && !isVictimHuman)) {
                        Danmaku.push(killer.name, `${victim.name} を撃破！`, killColor);
                    }
                }
            }

            if (victim.isPlayer) {
                handleGameOver(killer);
            } else {
                victim.die();
                if (killer && killer.isPlayer) {
                    Sound.playCrash();
                }
            }
        });

        if (frameCount % 10 === 0) {
            sortedSnakes = [...allSnakes].sort((a, b) => b.score - a.score);
            const myScore = player.score;
            // ★ 順位算出はホスト配信のスロット別順位と揃え、死亡中の個体を除外する（監査 L8 対応）
            const higher = allSnakes.filter(s => s && s !== player && !s.isDead && s.score > myScore).length;
            const myRank = higher + 1;
            const totalAlive = sortedSnakes.filter(s => s && !s.isDead).length;

            if (!NetworkManager.isMultiplayerActive || NetworkManager.isHost) {
                hud.updateStats(myRank, totalAlive, player.score);

                const topList = sortedSnakes.filter(s => s && !s.isDead).slice(0, 8);

                if (NetworkManager.isHost && NetworkManager.isMultiplayerActive) {
                    const slotRanks = {};
                    for (let sIdx = 0; sIdx < MAX_PLAYERS; sIdx++) {
                        let targetSnake = null;
                        if (sIdx === NetworkManager.mySlot) {
                            targetSnake = player;
                        } else {
                            targetSnake = remoteSnakes.get(sIdx);
                            if (!targetSnake) {
                                const dummyId = MAX_AIS + sIdx + 1;
                                targetSnake = allSnakes.find(s => s && !s.isPlayer && s.id === dummyId);
                            }
                        }

                        if (targetSnake && !targetSnake.isDead) {
                            const exactHigher = allSnakes.filter(s => s && s !== targetSnake && !s.isDead && s.score > targetSnake.score).length;
                            slotRanks[sIdx] = exactHigher + 1;
                        } else {
                            slotRanks[sIdx] = totalAlive;
                        }
                    }

                    NetBroadcaster.setLatestLeaderboard({
                        totalAlive: totalAlive,
                        ranks: slotRanks,
                        top: topList.map(s => {
                            let slotNum = s.id;
                            if (s === player) {
                                slotNum = NetworkManager.mySlot;
                            } else if (!s.isPlayer && s.id !== undefined) {
                                const isRemoteHuman = Boolean(
                                    s.isHumanPlayer ||
                                    (s.id < MAX_PLAYERS && NetworkManager.slots[s.id] && !NetworkManager.slots[s.id].isAI)
                                );

                                if (!isRemoteHuman) {
                                    if (s.id > MAX_AIS) {
                                        slotNum = s.id - MAX_AIS - 1;
                                    } else {
                                        slotNum = MAX_PLAYERS + (s.id - 1);
                                    }
                                }
                            }
                            // ★ 長大ユーザー名・絵文字のサロゲートペア安全クランプ（最大10文字）
                            const rawNameChars = Array.from(s.name || '');
                            const clampedName = rawNameChars.length > 10 ? rawNameChars.slice(0, 10).join('') : (s.name || '');

                            return {
                                slot: slotNum,
                                name: clampedName,
                                score: Math.floor(s.score || 0)
                            };
                        })
                    });
                }

                const listEl = document.getElementById('leaderboard-list');
                if (listEl) {
                    listEl.innerHTML = topList.map((s, idx) => {
                        let textColor = '#ffffff';
                        if (s === player) {
                            textColor = player.color || '#ffdd00';
                        } else {
                            const isRemoteHuman = Boolean(
                                s.isHumanPlayer ||
                                (NetworkManager.isMultiplayerActive && s.id !== undefined && s.id < MAX_PLAYERS && NetworkManager.slots[s.id] && !NetworkManager.slots[s.id].isAI)
                            );
                            if (isRemoteHuman) {
                                textColor = s.color || '#ffffff';
                            }
                        }

                        return `
                        <div style="display:flex; justify-content:space-between; align-items:center; color:${textColor}; font-weight:${s === player ? 'bold' : 'normal'}; font-size:12px; gap:6px;">
                            <div style="display:flex; align-items:center; min-width:0; flex:1; overflow:hidden;">
                                <span style="display:inline-block; width:18px; flex-shrink:0; font-feature-settings:'tnum'; text-align:left;">${idx + 1}.</span>
                                <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; flex:1;">${Danmaku.escapeHTML(s.name || '')}</span>
                            </div>
                            <span style="font-feature-settings:'tnum'; text-align:right; font-weight:700; flex-shrink:0; margin-left:6px;">${formatScore(s.score)}</span>
                        </div>
                    `;
                    }).join('');
                }
            }
        }
    }

    ctx.fillStyle = '#0b051a';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    if (gameState === 'playing' || gameState === 'gameover') {
        const camCenter = camera.getCenter(player);
        const viewW = canvas.width / camera.scale;
        const viewH = canvas.height / camera.scale;
        const cameraLeft = camCenter.x - viewW / 2;
        const cameraTop = camCenter.y - viewH / 2;

        camera.begin(ctx, canvas, camCenter.x, camCenter.y);
        camera.drawGrid(ctx, cameraLeft, cameraTop, viewW, viewH);

        world.draw(ctx, cameraLeft, cameraTop, viewW, viewH, frameCount);

        for (let i = sortedSnakes.length - 1; i >= 0; i--) {
            const s = sortedSnakes[i];
            if (s && ((s === player && !player.isDead) || s.isVisible)) {
                s.draw(ctx, frameCount, camera.scale);
            }
        }

        camera.end(ctx);

        const safeTop = PlatformDetector.inGravity ? SAFE_INSET_TOP_GRAVITY : SAFE_INSET_TOP_WEB;
        hud.drawRadar(ctx, canvas.width, safeTop, player.isDead ? { x: camCenter.x, y: camCenter.y, score: player.score } : player, sortedSnakes, camera.scale);
    }
}

runBootSequence({
    NetworkManager,
    player,
    UIController,
    EntryShield,
    Danmaku,
    getGameState: () => gameState
});