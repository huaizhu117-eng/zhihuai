import { getContext } from "../../../extensions.js";
import { getRequestHeaders } from "../../../../script.js";
import { callGenericPopup, POPUP_TYPE } from "../../../popup.js";

// ============ 工具函数 ============

function parseDate(dateStr) {
    if (!dateStr) return null;
    let d = new Date(dateStr);
    if (!isNaN(d.getTime())) return d;
    if (window.moment) {
        const m = window.moment(dateStr);
        if (m.isValid()) return m.toDate();
    }
    return null;
}

function formatDate(d) {
    if (!d) return "未知";
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

let lastStats = null;
let lastCharacter = null;

function getPersonaChoice(character) {
    if (!character) return null;
    try {
        return localStorage.getItem(`cs-persona-${character.avatar}`);
    } catch (e) {
        return null;
    }
}

function setPersonaChoice(character, avatarFile) {
    if (!character) return;
    try {
        localStorage.setItem(`cs-persona-${character.avatar}`, avatarFile);
    } catch (e) {}
}

function getUserAvatarSrc(character) {
    // 优先从当前页面已经渲染出来的用户消息头像里拿（在聊天里点的时候最准确）
    const img = $('.mes[is_user="true"] .avatar img').first();
    if (img.length && img.attr("src")) return img.attr("src");

    // 之前手动为这个角色选过的头像
    const chosen = getPersonaChoice(character);
    if (chosen) return `/User Avatars/${encodeURIComponent(chosen)}`;

    // 没选过就用默认persona兜底
    const context = getContext();
    const defaultPersona = context.powerUserSettings?.default_persona;
    if (defaultPersona) {
        return `/User Avatars/${encodeURIComponent(defaultPersona)}`;
    }

    return "";
}

function computeLongestStreak(daySet) {
    if (daySet.size === 0) return 0;
    const days = Array.from(daySet)
        .map((d) => new Date(d))
        .sort((a, b) => a - b);

    let longest = 1;
    let current = 1;
    for (let i = 1; i < days.length; i++) {
        const diffDays = Math.round((days[i] - days[i - 1]) / 86400000);
        if (diffDays === 1) {
            current++;
            longest = Math.max(longest, current);
        } else if (diffDays > 1) {
            current = 1;
        }
    }
    return longest;
}

function buildStats(chatArray, character) {
    let userMsgCount = 0;
    let charMsgCount = 0;
    let totalChars = 0;
    const daySet = new Set();
    const dayCountMap = {}; // 每天的消息条数，用来找单日最高
    let firstDate = null;
    let lastDate = null;
    const userHours = new Array(24).fill(0);
    const allHours = new Array(24).fill(0);

    let skippedNoMes = 0;
    let skippedSystem = 0;
    let counted = 0;

    for (const msg of chatArray) {
        if (!msg || typeof msg.mes !== "string") {
            skippedNoMes++;
            continue;
        }

        counted++;

        if (msg.is_user) userMsgCount++;
        else charMsgCount++;

        totalChars += msg.mes.length;

        const msgDate = parseDate(msg.send_date);
        if (msgDate) {
            const dayKey = msgDate.toDateString();
            daySet.add(dayKey);
            allHours[msgDate.getHours()]++;
            if (msg.is_user) userHours[msgDate.getHours()]++;
            dayCountMap[dayKey] = (dayCountMap[dayKey] || 0) + 1;
            if (!firstDate || msgDate < firstDate) firstDate = msgDate;
            if (!lastDate || msgDate > lastDate) lastDate = msgDate;
        }
    }

    // 找出消息条数最多的那一天
    let busiestDay = null;
    let busiestCount = 0;
    for (const [dayKey, count] of Object.entries(dayCountMap)) {
        if (count > busiestCount) {
            busiestCount = count;
            busiestDay = dayKey;
        }
    }

    const charAvatar = character
        ? `/thumbnail?type=avatar&file=${encodeURIComponent(character.avatar)}`
        : "";
    const userAvatar = getUserAvatarSrc(character);

    return {
        companionDays: daySet.size,
        dayCounts: dayCountMap,
        // 作息优先看你发消息的时间
        hourCounts: userHours.some((n) => n > 0) ? userHours : allHours,
        hoursFromUser: userHours.some((n) => n > 0),
        longestStreak: computeLongestStreak(daySet),
        totalMessages: userMsgCount + charMsgCount,
        totalChars,
        firstDate,
        lastDate,
        busiestDay: busiestDay ? new Date(busiestDay) : null,
        busiestCount,
        todayCount: dayCountMap[new Date().toDateString()] || 0,
        userAvatar,
        charAvatar,
        charFull: character ? `/characters/${encodeURIComponent(character.avatar)}` : "",
        charName: character ? character.name : "未打开角色",
        debugCounts: `原始${chatArray.length}条 → 无mes跳过${skippedNoMes} / 系统消息跳过${skippedSystem} / 计入${counted}`,
    };
}

// ============ 弹窗渲染 ============

function renderStatsPopup(stats) {
    $("#extensionsMenu").hide();
    lastStats = stats;

    const wanZi = (stats.totalChars / 10000).toFixed(1);

    const html = `
      <div id="chat-stats-modal" class="${isDaysBig() ? "cs-days-big" : ""}">
        <div class="cs-title"><span class="cs-author-icon" style="margin:0 6px 0 0;">🕷️</span>${stats.charName}<span class="cs-author-icon cs-web-icon"><svg viewBox="0 0 24 24" width="1.4em" height="1.4em" fill="none" stroke="currentColor" stroke-width="0.8" stroke-linecap="round" style="vertical-align:middle;"><path d="M12 12L23.0 12.0M12 12L19.8 19.8M12 12L12.0 23.0M12 12L4.2 19.8M12 12L1.0 12.0M12 12L4.2 4.2M12 12L12.0 1.0M12 12L19.8 4.2M15.5 12.0Q14.5 13.0 14.5 14.5Q13.0 14.5 12.0 15.5Q11.0 14.5 9.5 14.5Q9.5 13.0 8.5 12.0Q9.5 11.0 9.5 9.5Q11.0 9.5 12.0 8.5Q13.0 9.5 14.5 9.5Q14.5 11.0 15.5 12.0M18.5 12.0Q16.7 13.9 16.6 16.6Q13.9 16.7 12.0 18.5Q10.1 16.7 7.4 16.6Q7.3 13.9 5.5 12.0Q7.3 10.1 7.4 7.4Q10.1 7.3 12.0 5.5Q13.9 7.3 16.6 7.4Q16.7 10.1 18.5 12.0M21.5 12.0Q18.8 14.8 18.7 18.7Q14.8 18.8 12.0 21.5Q9.2 18.8 5.3 18.7Q5.2 14.8 2.5 12.0Q5.2 9.2 5.3 5.3Q9.2 5.2 12.0 2.5Q14.8 5.2 18.7 5.3Q18.8 9.2 21.5 12.0"/></svg></span><span class="cs-author-icon cs-style-icon">🎨</span></div>
        ${stats.charAvatar ? `
        <div class="cs-avatars" style="display:flex;align-items:center;justify-content:center;gap:14px;margin-bottom:14px;">
            <img class="cs-avatar" src="${stats.userAvatar}" style="width:60px;height:60px;border-radius:50%;object-fit:cover;background:#eee;" onerror="this.style.visibility='hidden'"/>
            <span class="cs-heart">⚡</span>
            <img class="cs-avatar" src="${getTheme() !== "default" ? stats.charFull : stats.charAvatar}" data-thumb="${stats.charAvatar}" data-full="${stats.charFull}" style="width:60px;height:60px;border-radius:50%;object-fit:cover;background:#eee;" onerror="this.style.visibility='hidden'"/>
        </div>
        <div class="cs-cycle-avatar">🔄换头像</div>
        <div class="cs-avatar-picker" style="display:none;"></div>
        ` : ""}
        <div class="cs-date-range">${formatDate(stats.firstDate)} - ${formatDate(stats.lastDate)}</div>

        <div class="cs-stat-row" data-key="days" ${isShown("days") ? "" : 'style="display:none;"'}>
            <div class="cs-icon">📅</div>
            <div class="cs-label">陪伴天数</div>
            <div class="cs-value">${stats.companionDays}<small> 天</small></div>
        </div>
        <div class="cs-stat-row" data-key="streak" ${isShown("streak") ? "" : 'style="display:none;"'}>
            <div class="cs-icon">🔥</div>
            <div class="cs-label">最长连续陪伴</div>
            <div class="cs-value">${stats.longestStreak}<small> 天</small></div>
        </div>
        <div class="cs-stat-row" data-key="messages" ${isShown("messages") ? "" : 'style="display:none;"'}>
            <div class="cs-icon">💬</div>
            <div class="cs-label">双方消息</div>
            <div class="cs-value">${stats.totalMessages}<small> 条</small></div>
        </div>
        <div class="cs-stat-row" data-key="busiest" ${isShown("busiest") ? "" : 'style="display:none;"'}>
            <div class="cs-icon">📈</div>
            <div class="cs-label">单日最高${stats.busiestDay ? `<div style="font-size:11px;opacity:0.6;">${stats.busiestDay.getFullYear()}年${stats.busiestDay.getMonth() + 1}月${stats.busiestDay.getDate()}日</div>` : ""}</div>
            <div class="cs-value">${stats.busiestCount}<small> 条</small></div>
        </div>
        <div class="cs-stat-row" data-key="today" ${isShown("today") ? "" : 'style="display:none;"'}>
            <div class="cs-icon">🌙</div>
            <div class="cs-label">今日已聊</div>
            <div class="cs-value">${stats.todayCount}<small> 条</small></div>
        </div>
        <div class="cs-stat-row" data-key="words" ${isShown("words") ? "" : 'style="display:none;"'}>
            <div class="cs-icon">🔤</div>
            <div class="cs-label">聊天字数</div>
            <div class="cs-value">${wanZi}<small> 万字</small></div>
        </div>

        ${nextMilestoneHtml(stats.companionDays)}
        <div class="cs-more-row" ${isShown("calendar") || isShown("hours") ? "" : 'style="display:none;"'}>
            <div class="cs-more-btn" data-tab="calendar" data-key="calendar" ${isShown("calendar") ? "" : 'style="display:none;"'}>📅 聊天日历</div>
            <div class="cs-more-btn" data-tab="hours" data-key="hours" ${isShown("hours") ? "" : 'style="display:none;"'}>⏰ 作息统计</div>
        </div>

        ${stats.debugInfo ? `<div style="font-size:11px;opacity:0.6;margin-top:14px;white-space:pre-line;">${stats.debugInfo}</div>` : ""}
      </div>`;

    // 用酒馆自带的弹窗系统显示，兼容性和层级都由酒馆自己保证
    callGenericPopup(html, POPUP_TYPE.TEXT, "", { okButton: "确定", allowVerticalScrolling: true });
}

// ============ 入口1：扩展菜单里看“当前打开的聊天” ============

function addMenuButton() {
    const buttonHtml = `
        <div id="chat-stats-button" class="list-group-item flex-container flexGap5 interactable" tabindex="0">
            <div class="fa-solid fa-chart-simple extensionsMenuExtensionButton"></div>
            <span>聊天统计（当前）</span>
        </div>`;
    $("#extensionsMenu").append(buttonHtml);

    $(document).on("click", "#chat-stats-button", function () {
        const context = getContext();
        const chat = context.chat || [];
        if (chat.length === 0) {
            toastr.warning("当前没有聊天记录");
            return;
        }
        const character = context.characters?.[context.characterId];
        lastCharacter = character;
        const stats = buildStats(chat, character);
        checkMilestone(character, stats.companionDays);
        renderStatsPopup(stats);
    });
}

// ============ 入口2：任何地方出现的 .select_chat_block 列表都加按钮 ============

async function showStatsForFile(fileName, character) {
    toastr.info("正在读取聊天记录…", "", { timeOut: 0, extendedTimeOut: 0 });
    try {
        const cleanName = fileName.replace(/\.jsonl$/, "");

        const response = await fetch("/api/chats/get", {
            method: "POST",
            headers: getRequestHeaders(),
            body: JSON.stringify({
                ch_name: character.name,
                file_name: cleanName,
                avatar_url: character.avatar,
            }),
        });

        if (!response.ok) {
            toastr.clear();
            alert("请求失败，状态码：" + response.status + "\n请求的文件名：" + cleanName);
            return;
        }

        const data = await response.json();
        const chatArray = Array.isArray(data) ? data : [];

        if (chatArray.length === 0) {
            toastr.clear();
            alert(
                "没能读到这条聊天的内容，可能是这条记录被重命名过、文件对不上了。\n\n" +
                    "请求的文件名：" +
                    cleanName,
            );
            return;
        }

        lastCharacter = character;

        // 临时调试信息：把实际请求内容和拿到的条数显示出来
        console.log("[聊天统计-调试] 请求文件名:", cleanName, "返回条数:", chatArray.length, data);

        const stats = buildStats(chatArray, character);
        checkMilestone(character, stats.companionDays);
        toastr.clear();
        renderStatsPopup(stats);
    } catch (err) {
        toastr.clear();
        console.error("[聊天统计] 读取失败:", err);
        alert("统计失败：" + err.message);
    }
}

function addStatsButtonToBlock(block) {
    const $block = $(block);
    if ($block.find(".cs-list-btn").length > 0) return; // 已经加过了

    const fileName = $block.attr("file_name");
    if (!fileName) return;

    const context = getContext();
    // 列表里可能是当前角色的，也可能是别的角色的（比如首页最近聊天）
    // 优先用块上如果带角色信息的属性，没有就退回用当前打开的角色
    const character = context.characters?.[context.characterId];
    if (!character) return;

    const btn = $(`<div class="cs-list-btn fa-solid fa-chart-simple" title="这条聊天的统计"></div>`);
    btn.data("filename", fileName);
    btn.data("character", character);

    const wrapper = $block.find(".select_chat_block_wrapper");
    if (wrapper.length) {
        wrapper.append(btn);
    } else {
        $block.append(btn);
    }
}

// ============ 冷落提醒 ============

const NEGLECT_THRESHOLD_DAYS = 7;

function isNeglectEnabled() {
    const v = localStorage.getItem("cs-neglect-enabled");
    return v === null ? true : v === "1"; // 默认开启
}

function setNeglectEnabled(val) {
    localStorage.setItem("cs-neglect-enabled", val ? "1" : "0");
}

function parseChatDateTitle(str) {
    if (!str) return null;
    const m = str.match(/(\d{4})年(\d{1,2})月(\d{1,2})日\s*(\d{1,2}):(\d{2})/);
    if (!m) return null;
    return new Date(
        parseInt(m[1], 10),
        parseInt(m[2], 10) - 1,
        parseInt(m[3], 10),
        parseInt(m[4], 10),
        parseInt(m[5], 10),
    );
}

function addNeglectBadge($info) {
    if (!isNeglectEnabled()) return;
    if ($info.find(".cs-neglect-badge").length > 0) return;

    const $dateEl = $info.find(".chatDate").first();
    if ($dateEl.length === 0) return;

    const dateTitle = $dateEl.attr("title"); // 例如 "2026年7月14日 17:21"
    const lastDate = parseChatDateTitle(dateTitle);
    if (!lastDate) return;

    const daysSince = Math.floor((Date.now() - lastDate.getTime()) / 86400000);
    if (daysSince < NEGLECT_THRESHOLD_DAYS) return;

    const badge = $(`<span class="cs-neglect-badge">💔${daysSince}天没聊了</span>`);
    $dateEl.after(badge);
}

function addStatsButtonToRecentChat(block) {
    const $info = $(block);
    if ($info.find(".cs-list-btn").length > 0) return; // 已经加过了

    const $chatNameDiv = $info.find(".chatName").first();
    if ($chatNameDiv.length === 0) return;

    // title属性里就是完整文件名，例如："岑樾 - 2026-07-06@22h14m23s932ms.jsonl"
    const fileName = $chatNameDiv.attr("title");
    const charName = $info.find(".characterName").first().text().trim();

    if (!fileName || !charName) return;

    const context = getContext();
    const character = (context.characters || []).find((c) => c.name === charName);
    if (!character) return;

    const btn = $(
        `<button type="button" class="menu_button menu_button_icon cs-list-btn interactable" title="这条聊天的统计" role="button" tabindex="0"><i class="fa-solid fa-chart-simple fa-fw"></i></button>`,
    );
    btn.data("filename", fileName);
    btn.data("character", character);

    const actions = $info.find(".chatActions").first();
    if (actions.length) {
        actions.prepend(btn);
    } else {
        $info.append(btn);
    }
}

function initChatListButtons() {
    // 页面加载时如果已经有列表了，先扫一遍
    $(".recentChatInfo").each(function () {
        addStatsButtonToRecentChat(this);
        addNeglectBadge($(this));
    });
    // 之前的“切换聊天”弹窗结构，如果存在也顺便支持
    $(".select_chat_block").each(function () {
        addStatsButtonToBlock(this);
    });

    const observer = new MutationObserver(() => {
        $(".recentChatInfo").each(function () {
            addStatsButtonToRecentChat(this);
            addNeglectBadge($(this));
        });
        $(".select_chat_block").each(function () {
            addStatsButtonToBlock(this);
        });
    });

    observer.observe(document.body, { childList: true, subtree: true });
}

// ============ 调试工具：找不到按钮位置时，用这个看真实结构 ============

function addDebugButton() {
    const buttonHtml = `
        <div id="cs-debug-button" class="list-group-item flex-container flexGap5 interactable" tabindex="0">
            <div class="fa-solid fa-magnifying-glass extensionsMenuExtensionButton"></div>
            <span>🔍调试：查看聊天行结构</span>
        </div>`;
    $("#extensionsMenu").append(buttonHtml);

    $(document).on("click", "#cs-debug-button", function () {
        // 聊天记录行上一定有 "xx.xxMB" 这种文件大小文字，这个比“删除图标”更精准
        const allEls = document.querySelectorAll("div, span, small");
        let target = null;

        for (const el of allEls) {
            const text = el.textContent || "";
            if (/^\s*\d+(\.\d+)?\s?MB\s*$/.test(text.trim())) {
                target = el;
                break;
            }
        }

        if (!target) {
            alert(
                "没找到聊天记录行。请确认现在停在【最近的聊天】首页（能看到岑樾、江裴肆这些记录的那个页面），不是已经点进某个角色聊天里面了，然后再点一次这个按钮",
            );
            return;
        }

        // 往上找几层，找到整行（包含头像、名字、日期、图标按钮的那个大容器）
        for (let i = 0; i < 5 && target.parentElement; i++) {
            target = target.parentElement;
            if (target.querySelector('[class*="trash"], [class*="delete"]')) break;
        }

        let html = target.outerHTML;
        if (html.length > 1800) {
            html = html.substring(0, 1800) + "\n...(太长，截断了)";
        }

        alert("找到的结构（把这个截图发给我）：\n\n" + html);
        console.log("[聊天统计-调试]", target);
    });
}

function addDebugAvatarButton() {
    const buttonHtml = `
        <div id="cs-debug-avatar-button" class="list-group-item flex-container flexGap5 interactable" tabindex="0">
            <div class="fa-solid fa-user extensionsMenuExtensionButton"></div>
            <span>🔍调试：user头像字段</span>
        </div>`;
    $("#extensionsMenu").append(buttonHtml);

    $(document).on("click", "#cs-debug-avatar-button", function () {
        const context = getContext();
        let info = "";

        const topKeys = Object.keys(context).filter((k) => /avatar|persona/i.test(k));
        info += "【顶层字段】\n";
        if (topKeys.length === 0) info += "（没有）\n";
        for (const k of topKeys) {
            let val = context[k];
            if (typeof val === "object") {
                try {
                    val = JSON.stringify(val).substring(0, 200);
                } catch (e) {
                    val = "[对象]";
                }
            }
            info += `${k} = ${val}\n`;
        }

        if (context.powerUserSettings && typeof context.powerUserSettings === "object") {
            const puKeys = Object.keys(context.powerUserSettings).filter((k) =>
                /avatar|persona/i.test(k),
            );
            info += "\n【powerUserSettings里】\n";
            if (puKeys.length === 0) info += "（没有）\n";
            for (const k of puKeys) {
                let val = context.powerUserSettings[k];
                if (typeof val === "object") {
                    try {
                        val = JSON.stringify(val).substring(0, 300);
                    } catch (e) {
                        val = "[对象]";
                    }
                }
                info += `${k} = ${val}\n`;
            }
        }

        alert(info || "没找到相关字段");
    });
}

// ============ 作者信息 ============

const AUTHOR_NOTICE =
    "✍🏻作者：槐🕷️/q2766593698（小红书同号）\n\n" +
    "⚠️重要事项⚠️\n" +
    "🔴只发布在QQ小群里，仅限在小群里的妹子们使用，退群即放弃使用权\n" +
    "🔴插件仅限定于个人（云）酒馆，禁止公共云酒馆‼️\n" +
    "🔴🈲任何形式的二传、倒卖、商业用途及非授权平台发布";

const STAT_ITEMS = [
    ["days", "📅", "陪伴天数"],
    ["streak", "🔥", "最长连续"],
    ["messages", "💬", "双方消息"],
    ["busiest", "📈", "单日最高"],
    ["today", "🌙", "今日已聊"],
    ["words", "🔤", "聊天字数"],
    ["next", "🎯", "下个纪念日"],
    ["calendar", "📅", "聊天日历"],
    ["hours", "⏰", "作息统计"],
];

// 天数大卡片：没手动设过时，原版用长条，其他主题用大卡片
function isDaysBig() {
    const v = localStorage.getItem("cs-days-big");
    return v === null ? getTheme() !== "default" : v === "1";
}

function isShown(key) {
    return localStorage.getItem(`cs-show-${key}`) !== "0"; // 默认显示
}

function boxStyle(on) {
    return `cursor:pointer;border-radius:10px;padding:6px 2px;text-align:center;font-size:12px;line-height:1.4;border:1.5px solid ${on ? "var(--cs-accent, #ff8a3d)" : "transparent"};background:${on ? "var(--cs-accent-soft, rgba(255,138,61,0.18))" : "var(--cs-card, rgba(128,128,128,0.12))"};opacity:${on ? 1 : 0.4};`;
}

function toggleBox(key, icon, label, on) {
    return `<div class="cs-toggle-box" data-key="${key}" style="${boxStyle(on)}"><div style="font-size:14px;">${icon}</div>${label}</div>`;
}

function renderAuthorPanelInner() {
    const grid = "display:grid;grid-template-columns:repeat(3,1fr);gap:8px;";
    return `
        <div style="text-align:left; white-space:pre-line; font-size:13px; line-height:1.6;">
          ${AUTHOR_NOTICE}
        </div>
        <hr style="margin:14px 0; opacity:0.3;"/>
        <div style="${grid}">
          ${STAT_ITEMS.map(([key, icon, label]) => toggleBox(key, icon, label, isShown(key))).join("")}
        </div>
        <hr style="margin:14px 0; opacity:0.3;"/>
        <div style="${grid}">
          ${toggleBox("bigdays", "🔍", "天数放大", isDaysBig())}
          ${toggleBox("milestone", "🔔", "纪念日提醒", isMilestoneEnabled())}
          ${toggleBox("neglect", "💔", "冷落提醒", isNeglectEnabled())}
        </div>
    `;
}

$(document).on("click", ".cs-author-icon", function (e) {
    e.stopPropagation();
    if ($(this).hasClass("cs-web-icon")) {
        showRankPanel();
        return;
    }
    if ($(this).hasClass("cs-style-icon")) {
        showStylePanel();
        return;
    }
    const html = `<div id="cs-author-panel">${renderAuthorPanelInner()}</div>`;
    callGenericPopup(html, POPUP_TYPE.TEXT, "", { okButton: "关闭", allowVerticalScrolling: true });
});

$(document).on("click", ".cs-toggle-box", function () {
    const key = $(this).attr("data-key");
    let on;
    if (key === "bigdays") {
        on = !isDaysBig();
        localStorage.setItem("cs-days-big", on ? "1" : "0");
        $("#chat-stats-modal").toggleClass("cs-days-big", on);
    } else if (key === "milestone") {
        on = !isMilestoneEnabled();
        setMilestoneEnabled(on);
    } else if (key === "neglect") {
        on = !isNeglectEnabled();
        setNeglectEnabled(on);
        toastr.info("刷新页面后生效");
    } else {
        on = !isShown(key);
        localStorage.setItem(`cs-show-${key}`, on ? "1" : "0");
        $(`#chat-stats-modal [data-key="${key}"]`).toggle(on);
        // 两个按钮都关掉时，整行一起收起
        $("#chat-stats-modal .cs-more-row").toggle(isShown("calendar") || isShown("hours"));
    }
    $(this).attr("style", boxStyle(on));
});

// ============ 🕸️ 楼层排行 + 冷落列表 ============

// 读取每个角色的所有聊天记录概况（条数、最后聊天时间），不含群聊
async function loadCharacterSummaries() {
    const characters = getContext().characters || [];
    const results = [];
    const chats = [];
    let failed = 0;

    for (let i = 0; i < characters.length; i += 8) {
        await Promise.all(
            characters.slice(i, i + 8).map(async (c) => {
                try {
                    const response = await fetch("/api/characters/chats", {
                        method: "POST",
                        headers: getRequestHeaders(),
                        body: JSON.stringify({ avatar_url: c.avatar }),
                    });
                    if (!response.ok) throw new Error(response.status);
                    const data = await response.json();
                    let floors = 0;
                    let last = null;
                    for (const chat of Object.values(data)) {
                        if (!chat || !chat.file_name) continue;
                        const count = Number(chat.chat_items) || 0;
                        floors += count;
                        const sig = `${chat.file_size}|${count}|${chat.last_mes}`;
                        chats.push({ name: c.name, avatar: c.avatar, file: chat.file_name, floors: count, sig });
                        const d = parseDate(chat.last_mes);
                        if (d && (!last || d > last)) last = d;
                    }
                    results.push({ name: c.name, avatar: c.avatar, floors, last });
                } catch (e) {
                    failed++;
                }
            }),
        );
    }
    return { results, chats, failed };
}

function listRow(mark, avatar, name, right) {
    const img = `<img class="cs-face" src="/thumbnail?type=avatar&file=${encodeURIComponent(avatar)}" style="width:36px;height:36px;flex-shrink:0;border-radius:50%;object-fit:cover;background:#ddd;margin-right:8px;" onerror="this.style.visibility='hidden'"/>`;
    const rank = ["🥇", "🥈", "🥉"].indexOf(mark) + 1;
    const top = rank ? ` cs-top ${["cs-top1", "cs-top2", "cs-top3th"][rank - 1]}` : "";
    return `<div class="cs-stat-row${top}">${mark ? `<div class="cs-mark" style="margin-right:6px;">${mark}</div>` : ""}${img}<div class="cs-label" style="min-width:0;">${name}</div><div class="cs-value">${right}</div></div>`;
}

function escapeText(str) {
    return $("<div>").text(str).html();
}

function rankMark(i) {
    return ["🥇", "🥈", "🥉"][i] || `${i + 1}.`;
}

// 档名：默认文件名只留日期，自己改过名的显示原名
function chatLabel(chat) {
    const name = chat.file.replace(/\.jsonl$/, "");
    const m = name.match(/(\d{4}-\d{1,2}-\d{1,2})\s*@/);
    return m ? m[1] : name;
}

// 默认只显示前10名
function rankList(rows) {
    const head = rows.length ? `<div class="cs-top3">${rows.slice(0, 3).join("")}</div>${rows.slice(3, 10).join("")}` : "";
    if (rows.length <= 10) return head;
    return `${head}<div class="cs-rank-rest" style="display:none;">${rows.slice(10).join("")}</div>
        <div class="cs-rank-more" style="cursor:pointer;text-align:center;opacity:0.7;text-decoration:underline;">展开全部（共${rows.length}个）</div>`;
}

$(document).on("click", ".cs-rank-more", function () {
    $(this).prev(".cs-rank-rest").show();
    $(this).remove();
});

// ============ 字数统计（点开字数榜才读取） ============

const WORD_CACHE_KEY = "cs-word-cache";

function formatWords(n) {
    return n >= 10000 ? `${(n / 10000).toFixed(1)}<small> 万字</small>` : `${n}<small> 字</small>`;
}

// 逐个读取聊天正文数字数；没变过的档直接用缓存
async function loadWordCounts(chats, onProgress, isAlive) {
    let cache = {};
    try {
        cache = JSON.parse(localStorage.getItem(WORD_CACHE_KEY) || "{}");
    } catch (e) {}

    const nextCache = {};
    const counted = [];
    let failed = 0;
    let done = 0;
    let next = 0;

    async function worker() {
        while (next < chats.length && isAlive()) {
            const chat = chats[next++];
            const key = `${chat.avatar}/${chat.file}`;
            try {
                let words = cache[key] && cache[key][0] === chat.sig ? cache[key][1] : null;
                if (words === null) {
                    const response = await fetch("/api/chats/get", {
                        method: "POST",
                        headers: getRequestHeaders(),
                        body: JSON.stringify({
                            ch_name: chat.name,
                            file_name: chat.file.replace(/\.jsonl$/, ""),
                            avatar_url: chat.avatar,
                        }),
                    });
                    if (!response.ok) throw new Error(response.status);
                    const data = await response.json();
                    if (!Array.isArray(data) || data.length === 0) throw new Error("empty");
                    words = data.reduce((sum, m) => sum + (m && typeof m.mes === "string" ? m.mes.length : 0), 0);
                }
                nextCache[key] = [chat.sig, words];
                counted.push({ ...chat, words });
            } catch (e) {
                failed++;
            }
            onProgress(++done, chats.length);
        }
    }

    // 聊天文件可能很大，一次只读3个
    await Promise.all([worker(), worker(), worker()]);

    try {
        localStorage.setItem(WORD_CACHE_KEY, JSON.stringify({ ...cache, ...nextCache }));
    } catch (e) {}

    return { counted, failed };
}

async function showWordRanks($panel) {
    if ($panel.data("wordsStarted")) return;
    $panel.data("wordsStarted", true);

    const $bodies = $panel.find('.cs-rank-body[data-tab="words"], .cs-rank-body[data-tab="singlewords"]');
    const { chats, failed: listFailed } = await $panel.data("summary");
    const { counted, failed } = await loadWordCounts(
        chats,
        (done, total) => $bodies.text(`正在数字数… ${done}/${total}`),
        () => $panel[0].isConnected,
    );
    if (!$panel[0].isConnected) return;

    const notes = [];
    if (listFailed) notes.push(`有${listFailed}个角色读取失败`);
    if (failed) notes.push(`有${failed}个聊天档读取失败`);
    const note = notes.length ? `<div style="font-size:12px;opacity:0.6;">${notes.join("，")}，没有算进去</div>` : "";

    const totals = {};
    for (const c of counted) {
        if (!totals[c.avatar]) totals[c.avatar] = { name: c.name, avatar: c.avatar, words: 0 };
        totals[c.avatar].words += c.words;
    }

    const totalHtml = rankList(
        Object.values(totals)
            .filter((r) => r.words > 0)
            .sort((a, b) => b.words - a.words)
            .map((r, i) => listRow(rankMark(i), r.avatar, escapeText(r.name), formatWords(r.words))),
    );
    const singleHtml = rankList(
        counted
            .filter((c) => c.floors > 1) // 只有开场白的档不算
            .sort((a, b) => b.words - a.words)
            .map((c, i) =>
                listRow(
                    rankMark(i),
                    c.avatar,
                    `${escapeText(c.name)}<div style="font-size:11px;opacity:0.6;word-break:break-all;">${escapeText(chatLabel(c))}</div>`,
                    formatWords(c.words),
                ),
            ),
    );

    $panel.find('.cs-rank-body[data-tab="words"]').html(note + (totalHtml || "还没有读到聊天记录"));
    $panel.find('.cs-rank-body[data-tab="singlewords"]').html(note + (singleHtml || "还没有读到聊天记录"));
}

// ============ 🎨 榜单美化 ============

function getRankStyle() {
    return localStorage.getItem("cs-rank-style") === "list" ? "list" : "podium";
}

function getTheme() {
    const theme = localStorage.getItem("cs-theme");
    return theme === "web" || theme === "sakura" || theme === "mint" || theme === "sea" || theme === "latte" ? theme : "default";
}

function applyTheme() {
    document.body.setAttribute("data-cs-theme", getTheme());
}
applyTheme();

$(document).on("click", ".cs-theme-box", function () {
    const value = $(this).attr("data-theme-name");
    localStorage.setItem("cs-theme", value);
    applyTheme();
    $(".cs-avatars .cs-avatar[data-full]").each(function () {
        $(this).attr("src", $(this).attr(value !== "default" ? "data-full" : "data-thumb"));
    });
    $("#chat-stats-modal").toggleClass("cs-days-big", isDaysBig());
    $(".cs-theme-box").each(function () {
        $(this).attr("style", boxStyle($(this).attr("data-theme-name") === value));
    });
});

function showStylePanel() {
    const current = getRankStyle();
    const box = (value, icon, label) =>
        `<div class="cs-style-box" data-style="${value}" style="${boxStyle(current === value)}"><div style="font-size:14px;">${icon}</div>${label}</div>`;
    const theme = getTheme();
    const themeBox = (value, icon, label) =>
        `<div class="cs-theme-box" data-theme-name="${value}" style="${boxStyle(theme === value)}"><div style="font-size:14px;">${icon}</div>${label}</div>`;
    const html = `<div id="cs-style-panel">
        <div style="margin-bottom:10px;">主题美化</div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:14px;">
          ${themeBox("default", "🍺", "跟随酒馆")}
          ${themeBox("web", "🌙", "月下蛛丝")}
          ${themeBox("sakura", "🎀", "手账拍立得")}
          ${themeBox("mint", "📖", "薄荷杂志")}
          ${themeBox("sea", "💿", "蓝调播放器")}
          ${themeBox("latte", "☕", "咖啡馆菜单")}
        </div>
        <div style="margin-bottom:10px;">榜单样式</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          ${box("podium", "🏆", "领奖台")}
          ${box("list", "📋", "长条榜")}
        </div>
    </div>`;
    callGenericPopup(html, POPUP_TYPE.TEXT, "", { okButton: "关闭" });
}

$(document).on("click", ".cs-style-box", function () {
    const value = $(this).attr("data-style");
    localStorage.setItem("cs-rank-style", value);
    $(".cs-style-box").each(function () {
        $(this).attr("style", boxStyle($(this).attr("data-style") === value));
    });
});

async function showRankPanel() {
    const html = `<div id="cs-rank-panel" class="${getRankStyle() === "podium" ? "cs-podium" : ""}">
        <div style="display:grid;grid-template-columns:repeat(6,1fr);gap:8px;margin-bottom:12px;">
          <div class="cs-rank-tab" data-tab="floors" style="grid-column:span 2;${boxStyle(true)}">🏆 总楼榜</div>
          <div class="cs-rank-tab" data-tab="single" style="grid-column:span 2;${boxStyle(false)}">📚 单档榜</div>
          <div class="cs-rank-tab" data-tab="neglect" style="grid-column:span 2;${boxStyle(false)}">💔 冷落榜</div>
          <div class="cs-rank-tab" data-tab="words" style="grid-column:span 3;${boxStyle(false)}">🔤 总字榜</div>
          <div class="cs-rank-tab" data-tab="singlewords" style="grid-column:span 3;${boxStyle(false)}">📝 单档字榜</div>
        </div>
        <div class="cs-rank-body" data-tab="floors">正在读取…</div>
        <div class="cs-rank-body" data-tab="single" style="display:none;">正在读取…</div>
        <div class="cs-rank-body" data-tab="neglect" style="display:none;">正在读取…</div>
        <div class="cs-rank-body" data-tab="words" style="display:none;">正在读取…</div>
        <div class="cs-rank-body" data-tab="singlewords" style="display:none;">正在读取…</div>
    </div>`;
    callGenericPopup(html, POPUP_TYPE.TEXT, "", { okButton: "关闭", allowVerticalScrolling: true });

    const summary = loadCharacterSummaries();
    $("#cs-rank-panel").data("summary", summary);
    const { results, chats, failed } = await summary;
    const note = failed ? `<div style="font-size:12px;opacity:0.6;">有${failed}个角色读取失败，没有算进去</div>` : "";

    const ranked = results.filter((r) => r.floors > 0).sort((a, b) => b.floors - a.floors);
    const floorsHtml = rankList(
        ranked.map((r, i) => listRow(rankMark(i), r.avatar, escapeText(r.name), `${r.floors}<small> 楼</small>`)),
    );

    const singleHtml = rankList(
        chats
            .filter((c) => c.floors > 1) // 只有开场白的档不算
            .sort((a, b) => b.floors - a.floors)
            .map((c, i) =>
                listRow(
                    rankMark(i),
                    c.avatar,
                    `${escapeText(c.name)}<div style="font-size:11px;opacity:0.6;word-break:break-all;">${escapeText(chatLabel(c))}</div>`,
                    `${c.floors}<small> 楼</small>`,
                ),
            ),
    );

    const neglected = results
        .filter((r) => r.floors > 1 && r.last) // 只有开场白的不算
        .map((r) => ({ ...r, days: Math.floor((Date.now() - r.last.getTime()) / 86400000) }))
        .filter((r) => r.days >= NEGLECT_THRESHOLD_DAYS)
        .sort((a, b) => b.days - a.days);
    const neglectHtml = neglected
        .map((r) => listRow("", r.avatar, escapeText(r.name), `${r.days}<small> 天</small>`))
        .join("");

    const $panel = $("#cs-rank-panel");
    $panel.find('.cs-rank-body[data-tab="floors"]').html(note + (floorsHtml || "还没有读到聊天记录"));
    $panel.find('.cs-rank-body[data-tab="single"]').html(note + (singleHtml || "还没有读到聊天记录"));
    $panel.find('.cs-rank-body[data-tab="neglect"]').html(note + (neglectHtml || `没有超过${NEGLECT_THRESHOLD_DAYS}天没聊的角色 👍`));
}

$(document).on("click", ".cs-rank-tab", function () {
    const tab = $(this).attr("data-tab");
    $(".cs-rank-tab").each(function () {
        const span = $(this).attr("data-tab") === "words" || $(this).attr("data-tab") === "singlewords" ? 3 : 2;
        $(this).attr("style", `grid-column:span ${span};` + boxStyle($(this).attr("data-tab") === tab));
    });
    $(".cs-rank-body").hide();
    $(`.cs-rank-body[data-tab="${tab}"]`).show();
    if (tab === "words" || tab === "singlewords") showWordRanks($("#cs-rank-panel"));
});

// ============ 下一个纪念日 ============

function nextMilestoneHtml(days) {
    const next = MILESTONES.find((m) => m > days);
    if (!next) return `<div class="cs-next" data-key="next" ${isShown("next") ? "" : 'style="display:none;"'}>🎉 所有纪念日都达成啦</div>`;
    const prev = [...MILESTONES].reverse().find((m) => m <= days) || 0;
    const percent = Math.round(((days - prev) / (next - prev)) * 100);
    return `<div class="cs-next" data-key="next" ${isShown("next") ? "" : 'style="display:none;"'}>再聊 <b>${next - days}</b> 天，迎来 <b>${next}</b> 天纪念日
        <div class="cs-next-bar"><i style="width:${percent}%"></i></div></div>`;
}

// ============ 聊天日历 + 作息统计 ============

function calendarHtml(stats, year, month) {
    const first = new Date(year, month, 1);
    const total = new Date(year, month + 1, 0).getDate();
    const index = year * 12 + month;
    const indexOf = (d) => (d ? d.getFullYear() * 12 + d.getMonth() : index);

    let cells = ["日", "一", "二", "三", "四", "五", "六"].map((w) => `<div style="opacity:.6;">${w}</div>`).join("");
    cells += "<div></div>".repeat(first.getDay());
    let activeDays = 0;
    let monthCount = 0;
    for (let day = 1; day <= total; day++) {
        const count = stats.dayCounts[new Date(year, month, day).toDateString()] || 0;
        // 颜色深浅：相对单日最高分4档
        const level = count ? Math.max(1, Math.ceil((count / stats.busiestCount) * 4)) : 0;
        if (count) activeDays++;
        monthCount += count;
        cells += `<div class="cs-cal-day cs-lv${level}" data-info="${month + 1}月${day}日 · ${count} 条"><span>${day}</span></div>`;
    }

    const nav = (step, text, off) => `<div class="cs-cal-nav ${off ? "cs-off" : ""}" data-month="${index + step}">${text}</div>`;
    return `<div class="cs-cal-head">${nav(-1, "‹", index <= indexOf(stats.firstDate))}<div>${year}年${month + 1}月</div>${nav(1, "›", index >= indexOf(stats.lastDate))}</div>
        <div class="cs-cal-grid">${cells}</div>
        <div class="cs-cal-info">本月聊了 ${activeDays} 天，共 ${monthCount} 条（点日期看当天）</div>`;
}

function hoursHtml(stats) {
    const hours = stats.hourCounts;
    const total = hours.reduce((a, b) => a + b, 0);
    if (!total) return `<div style="margin-top:20px;">没有读到消息时间</div>`;
    const max = Math.max(...hours);
    const peak = hours.indexOf(max);
    const bars = hours.map((n, h) => `<i class="${h === peak ? "cs-peak" : ""}" style="height:${(n / max) * 100}%" title="${h}点 ${n}条"></i>`).join("");
    const periods = [["🌌 凌晨 0-6", 0], ["🌤️ 上午 6-12", 6], ["☀️ 下午 12-18", 12], ["🌙 晚上 18-24", 18]]
        .map(([name, start]) => {
            const percent = Math.round((hours.slice(start, start + 6).reduce((a, b) => a + b, 0) / total) * 100);
            return `<div class="cs-period"><div>${name}</div><div class="cs-next-bar" style="margin:0;"><i style="width:${percent}%"></i></div><div>${percent}%</div></div>`;
        })
        .join("");
    return `<div style="margin-top:14px;">${stats.hoursFromUser ? "你最常在" : "消息最多的是"} <b style="font-size:20px;">${peak}:00 - ${peak + 1}:00</b> ${stats.hoursFromUser ? "找TA聊天" : ""}</div>
        <div class="cs-hours">${bars}</div>
        <div class="cs-hours-axis"><span>0点</span><span>6点</span><span>12点</span><span>18点</span><span>24点</span></div>
        ${periods}`;
}

$(document).on("click", ".cs-more-btn", function () {
    if (!lastStats) return;
    const tab = $(this).attr("data-tab");
    const last = lastStats.lastDate || new Date();
    const button = (key, label) => `<div class="cs-more-tab ${tab === key ? "cs-on" : ""}" data-tab="${key}">${label}</div>`;
    const html = `<div id="cs-more-panel">
        <div class="cs-more-row">${isShown("calendar") ? button("calendar", "📅 聊天日历") : ""}${isShown("hours") ? button("hours", "⏰ 作息统计") : ""}</div>
        <div class="cs-more-body" data-tab="calendar" style="${tab === "calendar" ? "" : "display:none;"}">${calendarHtml(lastStats, last.getFullYear(), last.getMonth())}</div>
        <div class="cs-more-body" data-tab="hours" style="${tab === "hours" ? "" : "display:none;"}">${hoursHtml(lastStats)}</div>
    </div>`;
    callGenericPopup(html, POPUP_TYPE.TEXT, "", { okButton: "关闭", allowVerticalScrolling: true });
});

$(document).on("click", ".cs-more-tab", function () {
    const tab = $(this).attr("data-tab");
    $(this).addClass("cs-on").siblings().removeClass("cs-on");
    $(".cs-more-body").hide();
    $(`.cs-more-body[data-tab="${tab}"]`).show();
});

$(document).on("click", ".cs-cal-nav", function () {
    const index = Number($(this).attr("data-month"));
    $(this).closest(".cs-more-body").html(calendarHtml(lastStats, Math.floor(index / 12), index % 12));
});

$(document).on("click", ".cs-cal-day", function () {
    $(this).addClass("cs-picked").siblings().removeClass("cs-picked");
    $(this).closest(".cs-more-body").find(".cs-cal-info").text($(this).attr("data-info"));
});

// ============ 纪念日提醒 ============

const MILESTONES = [7, 30, 50, 100, 200, 365, 500, 1000];

function isMilestoneEnabled() {
    const v = localStorage.getItem("cs-milestone-enabled");
    return v === null ? true : v === "1"; // 默认开启
}

function setMilestoneEnabled(val) {
    localStorage.setItem("cs-milestone-enabled", val ? "1" : "0");
}

function checkMilestone(character, companionDays) {
    if (!isMilestoneEnabled() || !character) return;

    const key = `cs-milestone-seen-${character.avatar}`;
    let seen = [];
    try {
        seen = JSON.parse(localStorage.getItem(key) || "[]");
    } catch (e) {
        seen = [];
    }

    let hasNew = false;
    for (const m of MILESTONES) {
        if (companionDays >= m && !seen.includes(m)) {
            toastr.success(`和 ${character.name} 已经陪伴了 ${m} 天啦 🎉`, "纪念日", {
                timeOut: 6000,
            });
            seen.push(m);
            hasNew = true;
        }
    }

    if (hasNew) {
        localStorage.setItem(key, JSON.stringify(seen));
    }
}

function addMilestoneToggleButton() {
    const buttonHtml = `
        <div id="cs-milestone-toggle" class="list-group-item flex-container flexGap5 interactable" tabindex="0">
            <div class="fa-solid fa-bell extensionsMenuExtensionButton"></div>
            <span>🔔纪念日提醒：${isMilestoneEnabled() ? "开" : "关"}</span>
        </div>`;
    $("#extensionsMenu").append(buttonHtml);

    $(document).on("click", "#cs-milestone-toggle", function () {
        const next = !isMilestoneEnabled();
        setMilestoneEnabled(next);
        $(this).find("span").text(`🔔纪念日提醒：${next ? "开" : "关"}`);
        toastr.info(next ? "纪念日提醒已开启" : "纪念日提醒已关闭");
    });
}

// 每次切换/打开聊天时，自动检查一次当前角色是否到达纪念日（不用专门点统计才会提醒）
function initMilestoneAutoCheck() {
    try {
        const context = getContext();
        if (!context.eventSource || !context.event_types) return;

        context.eventSource.on(context.event_types.CHAT_CHANGED, function () {
            const ctx = getContext();
            const chat = ctx.chat || [];
            if (chat.length === 0) return;
            const character = ctx.characters?.[ctx.characterId];
            if (!character) return;
            const stats = buildStats(chat, character);
            checkMilestone(character, stats.companionDays);
        });
    } catch (e) {
        console.error("[聊天统计] 纪念日自动检测初始化失败:", e);
    }
}

// ============ 换头像 ============

$(document).on("click", ".cs-cycle-avatar", function () {
    const $picker = $(this).next(".cs-avatar-picker");

    if ($picker.is(":visible")) {
        $picker.hide().empty();
        return;
    }

    const context = getContext();
    const personas = context.powerUserSettings?.personas || {};
    const files = Object.keys(personas);

    if (files.length === 0) {
        alert("没有找到任何persona头像");
        return;
    }

    $picker.empty();
    files.forEach((file) => {
        const thumb = $(
            `<img class="cs-avatar-choice" src="/User Avatars/${encodeURIComponent(file)}" />`,
        );
        thumb.on("click", function (e) {
            e.stopPropagation();
            e.preventDefault();
            if (!lastCharacter) return;
            setPersonaChoice(lastCharacter, file);
            const newSrc = `/User Avatars/${encodeURIComponent(file)}`;
            if (lastStats) lastStats.userAvatar = newSrc;
            // 原地换图，不重新弹窗
            $(".cs-avatars .cs-avatar").first().attr("src", newSrc).css("visibility", "visible");
            $picker.hide().empty();
        });
        $picker.append(thumb);
    });

    $picker.show();
});

// 头像点击也用捕获阶段拦截，防止触发酒馆自带的查看大图
document.addEventListener(
    "click",
    function (e) {
        if (e.target && e.target.classList && e.target.classList.contains("cs-avatar")) {
            e.preventDefault();
            e.stopPropagation();
            if (e.stopImmediatePropagation) e.stopImmediatePropagation();
        }
    },
    true,
);

// 用捕获阶段拦截，确保比酒馆自己"点这一行打开聊天"的监听更早触发
document.addEventListener(
    "click",
    function (e) {
        const btn = e.target.closest && e.target.closest(".cs-list-btn");
        if (!btn) return;

        e.preventDefault();
        e.stopPropagation();
        if (e.stopImmediatePropagation) e.stopImmediatePropagation();

        const fileName = $(btn).data("filename");
        const character = $(btn).data("character");
        if (fileName && character) {
            showStatsForFile(fileName, character);
        }
    },
    true,
);

// ============ 初始化 ============

jQuery(async () => {
    addMenuButton();
    initChatListButtons();
    initMilestoneAutoCheck();
});
