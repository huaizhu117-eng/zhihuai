import { getContext } from "../../../extensions.js";
import { getRequestHeaders } from "../../../../script.js";
import { callGenericPopup, POPUP_TYPE } from "../../../popup.js";

// ============ 工具函数 ============

function parseDate(dateStr) {
    if (!dateStr) return null;
    // 纯数字时间戳，或酒馆旧格式 2025-3-1@12h07m30s
    if (/^\d{10,13}$/.test(dateStr)) return new Date(Number(dateStr) * (String(dateStr).length === 10 ? 1000 : 1));
    const st = String(dateStr).match(/^(\d{4})-(\d{1,2})-(\d{1,2})\s*@\s*(\d{1,2})h\s*(\d{1,2})m/);
    if (st) return new Date(st[1], st[2] - 1, st[3], st[4], st[5]);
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

    let maxReroll = 0;
    let maxRerollDate = null;
    let todayReroll = 0;
    let greetingPassed = false; // 开场白的备选不是重roll
    let userChars = 0;
    let charChars = 0;
    const replyLengths = [];
    const models = {};
    let maxUserLength = 0;
    let maxCharLength = 0;
    let rerollRun = 0;
    let noRerollRun = 0;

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

        // 重roll：同一条回复除第一版以外的版本
        const isGreeting = !greetingPassed && !msg.is_user;
        greetingPassed = true;

        const textLength = msg.mes.replace(/<[^>]*>/g, "").length;
        if (msg.is_user) userChars += textLength;
        else charChars += textLength;
        if (msg.is_user) maxUserLength = Math.max(maxUserLength, textLength);
        else if (!isGreeting) {
            maxCharLength = Math.max(maxCharLength, textLength);
            // 连续多少条回复一次过
            rerollRun = Array.isArray(msg.swipes) && msg.swipes.length > 1 ? 0 : rerollRun + 1;
            noRerollRun = Math.max(noRerollRun, rerollRun);
        }
        if (!msg.is_user && !isGreeting && !msg.is_system) replyLengths.push(textLength);
        if (!msg.is_user && !isGreeting) countModels(models, msg);

        if (!isGreeting && !msg.is_user && Array.isArray(msg.swipes) && msg.swipes.length > 1) {
            const n = msg.swipes.length - 1;
            if (n > maxReroll) {
                maxReroll = n;
                maxRerollDate = msgDate;
            }
            // 每个版本有自己的生成时间，没有的话按这条消息的时间算
            for (let i = 1; i <= n; i++) {
                const d = parseDate(msg.swipe_info?.[i]?.send_date) || msgDate;
                if (d && d.toDateString() === new Date().toDateString()) todayReroll++;
            }
        }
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
        maxReroll,
        maxRerollDate,
        todayReroll,
        maxUserLength,
        maxCharLength,
        noRerollRun,
        userChars,
        charChars,
        avgReply: average(replyLengths),
        recentReply: average(replyLengths.slice(-20)),
        models,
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

// ============ 字数对比 / 回复长度 / 模型统计 ============

function average(list) {
    return list.length ? Math.round(list.reduce((a, b) => a + b, 0) / list.length) : 0;
}

// 每个左右滑版本单独记模型；没被留下的算“被换掉”
function countModels(models, msg) {
    const versions = Array.isArray(msg.swipes) && msg.swipes.length > 1 ? msg.swipes.length : 1;
    const kept = versions > 1 ? (msg.swipe_id ?? versions - 1) : 0;
    for (let i = 0; i < versions; i++) {
        const extra = (versions > 1 && msg.swipe_info?.[i]?.extra) || (i === kept ? msg.extra : null);
        if (!extra?.model && msg.is_system) continue;
        const name = extra?.model || "未记录模型";
        const api = extra?.api || "";
        const key = `${api}|${name}`;
        const item = models[key] || (models[key] = { name, api, total: 0, dropped: 0 });
        item.total++;
        if (i !== kept) item.dropped++;
    }
}

function compareHtml(stats) {
    const total = stats.userChars + stats.charChars;
    const percent = total ? Math.round((stats.userChars / total) * 100) : 50;
    const verdict = stats.userChars === stats.charChars ? "打了个平手" : stats.userChars > stats.charChars ? "你更话痨" : "TA更话痨";
    return `<div class="cs-next" data-key="compare" ${isShown("compare") ? "" : 'style="display:none;"'}>
        🗣️ ${verdict}
        <div style="display:flex;justify-content:space-between;font-size:12px;margin-top:6px;"><span>你 ${formatWords(stats.userChars)}</span><span>TA ${formatWords(stats.charChars)}</span></div>
        <div class="cs-next-bar"><i style="width:${percent}%"></i></div></div>`;
}

function modelHtml(stats) {
    const list = Object.values(stats.models).sort((a, b) => b.total - a.total);
    if (!list.length) return `<div style="margin-top:14px;">还没有回复记录</div>`;
    const worst = list.filter((m) => m.dropped > 0).sort((a, b) => b.dropped - a.dropped)[0];
    const rows = list
        .map((m) => `<div class="cs-stat-row"><div class="cs-label" style="min-width:0;font-size:12px;word-break:break-all;">${escapeText(m.name)}<div style="font-size:11px;opacity:0.6;">${m.api ? escapeText(m.api) + " · " : ""}生成${m.total}版 · 换掉${m.dropped}版（${Math.round((m.dropped / m.total) * 100)}%）</div></div><div class="cs-value">${m.total - m.dropped}<small> 条</small></div></div>`)
        .join("");
    return `<div style="margin:12px 0 10px;">${worst ? `被重roll最多：<b>${escapeText(worst.name)}</b>（${worst.dropped}版）` : "还没有重roll过 👍"}</div>
        ${rows}<div style="font-size:11px;opacity:0.6;">右边的数字是最后留下的条数</div>`;
}

function showModelPanel() {
    callGenericPopup(
        `<div id="cs-more-panel"><div style="font-size:17px;font-weight:700;">🤖 模型统计</div>${modelHtml(lastStats)}</div>`,
        POPUP_TYPE.TEXT,
        "",
        { okButton: "关闭", allowVerticalScrolling: true },
    );
}

// ============ 🙂 心情打卡 + 📝 聊天小记（跟着角色走） ============

const MOODS = ["🥰", "😊", "😐", "😢", "😡"];
let diaryCharacter = null;

function getDiary() {
    if (!diaryCharacter) return {};
    try {
        return JSON.parse(localStorage.getItem(`cs-diary-${diaryCharacter.avatar}`) || "{}") || {};
    } catch (e) {
        return {};
    }
}

function setDiary(day, field, value) {
    if (!diaryCharacter) return false;
    const diary = getDiary();
    const entry = { ...diary[day], [field]: value };
    if (!entry[field]) delete entry[field];
    if (Object.keys(entry).length) diary[day] = entry;
    else delete diary[day];
    try {
        localStorage.setItem(`cs-diary-${diaryCharacter.avatar}`, JSON.stringify(diary));
        return true;
    } catch (e) {
        toastr.warning("浏览器存储满了，没保存上");
        return false;
    }
}

function diaryEditorHtml(day) {
    const entry = getDiary()[day] || {};
    let html = "";
    if (isShown("mood")) {
        const moods = MOODS.map((m) => `<span class="cs-mood ${entry.mood === m ? "cs-on" : ""}" data-mood="${m}">${m}</span>`).join("");
        html += `<div class="cs-moods" data-day="${day}">${moods}</div>`;
    }
    if (isShown("note")) {
        const value = escapeText(entry.note || "").replace(/"/g, "&quot;");
        html += `<input class="text_pole cs-note" data-day="${day}" maxlength="60" placeholder="写一句这天的小记" value="${value}"/>
            <div class="cs-more-row"><div class="cs-note-save cs-action">保存小记</div></div>`;
    }
    return html;
}

// 日历格子上的心情和小记标记
function refreshCell(day) {
    const entry = getDiary()[day] || {};
    const $cell = $(`#cs-more-panel .cs-cal-day[data-day="${day}"]`);
    $cell.find("em").text(isShown("mood") ? entry.mood || "" : "");
    $cell.toggleClass("cs-noted", isShown("note") && !!entry.note);
}

$(document).on("click", ".cs-mood", function () {
    const day = $(this).parent().attr("data-day");
    const mood = $(this).hasClass("cs-on") ? "" : $(this).attr("data-mood");
    if (!setDiary(day, "mood", mood)) return;
    $(this).siblings().removeClass("cs-on");
    $(this).toggleClass("cs-on", !!mood);
    refreshCell(day);
});

$(document).on("click", ".cs-note-save", function () {
    const $input = $(this).closest(".cs-cal-info").find(".cs-note");
    const day = $input.attr("data-day");
    if (!setDiary(day, "note", String($input.val()).trim())) return;
    refreshCell(day);
    toastr.success("记下啦");
});

// ============ ⚔️ 角色对比 ============

function versusHtml(a, b) {
    const rows = [
        ["聊过天数", "days"],
        ["总楼层", "floors"],
        ["总字数", "words"],
        ["重roll次数", "rerolls"],
    ];
    const show = (key, n) => (key === "words" ? formatWords(n) : n);
    const head = (r) => `<div><img src="/thumbnail?type=avatar&file=${encodeURIComponent(r.avatar)}" class="cs-vs-face" onerror="this.style.visibility='hidden'"/><div>${escapeText(r.name)}</div></div>`;
    return `<div class="cs-vs-row">${head(a)}<div>VS</div>${head(b)}</div>
        ${rows.map(([label, key]) => `<div class="cs-vs-row cs-stat-row"><div class="${a[key] > b[key] ? "cs-win" : ""}">${show(key, a[key])}</div><div>${label}</div><div class="${b[key] > a[key] ? "cs-win" : ""}">${show(key, b[key])}</div></div>`).join("")}`;
}

function sumCharacter(character, counted) {
    const days = new Set();
    const result = { name: character.name, avatar: character.avatar, floors: 0, words: 0, rerolls: 0 };
    for (const c of counted.filter((x) => x.avatar === character.avatar)) {
        Object.keys(c.days).forEach((d) => days.add(d));
        result.floors += c.floors;
        result.words += c.words;
        result.rerolls += c.rerolls;
    }
    result.days = days.size;
    return result;
}

function showVersusPanel() {
    const characters = getContext().characters || [];
    if (characters.length < 2) {
        toastr.warning("至少要有两个角色才能对比");
        return;
    }
    const current = Math.max(0, characters.findIndex((c) => c.avatar === lastCharacter?.avatar));
    const select = (side, chosen) =>
        `<select class="text_pole cs-vs-select" data-side="${side}">${characters.map((c, i) => `<option value="${i}" ${i === chosen ? "selected" : ""}>${escapeText(c.name)}</option>`).join("")}</select>`;
    callGenericPopup(
        `<div id="cs-more-panel"><div style="font-size:17px;font-weight:700;">⚔️ 角色对比</div>
            ${select("a", current)}${select("b", current === 0 ? 1 : 0)}
            <div class="cs-more-row"><div class="cs-vs-go cs-action">开始对比</div></div>
            <div class="cs-vs-body"></div></div>`,
        POPUP_TYPE.TEXT,
        "",
        { okButton: "关闭", allowVerticalScrolling: true },
    );
}

$(document).on("click", ".cs-vs-go", async function () {
    const $panel = $(this).closest("#cs-more-panel");
    const $body = $panel.find(".cs-vs-body");
    const characters = getContext().characters || [];
    const [a, b] = ["a", "b"].map((side) => characters[Number($panel.find(`.cs-vs-select[data-side="${side}"]`).val())]);
    if (!a || !b || a.avatar === b.avatar) {
        toastr.warning("选两个不一样的角色");
        return;
    }
    $body.text("正在读取…");
    const run = (($body.data("run") || 0) + 1);
    $body.data("run", run);
    const { chats, failed: listFailed } = await loadCharacterSummaries();
    const { counted, failed } = await loadChatDetails(
        chats.filter((c) => c.avatar === a.avatar || c.avatar === b.avatar),
        (done, total) => $body.data("run") === run && $body.text(`正在读取… ${done}/${total}`),
        () => $body[0].isConnected,
    );
    if (!$body[0].isConnected || $body.data("run") !== run) return;
    $body.html(failNote(listFailed, failed) + versusHtml(sumCharacter(a, counted), sumCharacter(b, counted)));
});

// ============ 🏅 成就徽章（按当前聊天档） ============

function achievementList(stats) {
    const hours = stats.hoursFromUser ? stats.hourCounts : [];
    const sum = (from, to) => hours.slice(from, to).reduce((x, y) => x + y, 0);
    const days = Object.keys(stats.dayCounts).map((k) => new Date(k)).sort((x, y) => x - y);
    const on = (...dates) => days.filter((d) => dates.includes(`${d.getMonth() + 1}-${d.getDate()}`)).length;
    const weekend = days.filter((d) => d.getDay() === 0 || d.getDay() === 6).length;
    const longestGap = days.reduce((max, d, i) => (i ? Math.max(max, Math.round((d - days[i - 1]) / 86400000)) : 0), 0);

    // 同一类按档位一级级往上
    const tiers = (value, unit, list) => list.map(([icon, name, goal, label]) => [icon, name, label || `${goal}${unit}`, value, goal]);
    return [
        ["💬 楼层", tiers(stats.totalMessages, "楼", [["🌱", "初次见面", 1], ["🧱", "打好地基", 100], ["🏠", "小小屋顶", 300], ["🏡", "带个院子", 500], ["🏢", "高楼初起", 1000], ["🏬", "越盖越高", 1500], ["🏙️", "城市天际", 2000], ["🗼", "摩天高塔", 3000], ["🚠", "云端漫步", 5000], ["🛰️", "冲出大气", 8000], ["🪐", "通天之塔", 10000, "1万楼"]])],
        ["📚 字数", tiers(stats.totalChars, "字", [["✏️", "落下第一笔", 10000, "1万字"], ["📝", "小有篇章", 100000, "10万字"], ["📖", "半部小说", 500000, "50万字"], ["📕", "百万长篇", 1000000, "100万字"], ["📗", "三部曲", 3000000, "300万字"], ["📚", "一整书架", 5000000, "500万字"], ["🏛️", "千万巨著", 10000000, "1000万字"], ["🗂️", "私人书库", 15000000, "1500万字"], ["🌌", "星河长卷", 20000000, "2000万字"], ["✨", "浩瀚无边", 30000000, "3000万字"]])],
        ["📅 陪伴天数", tiers(stats.companionDays, "天", [["🤝", "三天熟络", 3], ["🌼", "一周相识", 7], ["🌿", "半月知己", 14], ["💞", "满月纪念", 30], ["🎀", "两月情长", 60], ["💯", "百日陪伴", 100], ["🌻", "半年之约", 180], ["🎂", "一周年", 365]])],
        ["🔥 连续聊天", tiers(stats.longestStreak, "天", [["🕯️", "小火苗", 3], ["🔥", "七日之约", 7], ["🏮", "长明灯", 14], ["☀️", "风雨无阻", 30], ["🌞", "雷打不动", 60], ["⛰️", "百日不断", 100]])],
        ["🚀 单日爆发", tiers(stats.busiestCount, "条", [["🐤", "话匣打开", 30], ["🐇", "聊得起劲", 50], ["🚀", "单日破百", 100], ["🌪️", "难舍难分", 200], ["🌋", "停不下来", 300]])],
        ["🕐 作息", [
            ["🌅", "早安问候", "5-9点发10条", sum(5, 9), 10],
            ["🍱", "午休搭子", "12-14点发30条", sum(12, 14), 30],
            ["🌙", "深夜常客", "0-5点发10条", sum(0, 5), 10],
            ["🦉", "通宵达旦", "0-5点发100条", sum(0, 5), 100],
            ["🛋️", "周末有约", "8个周末日聊天", weekend, 8],
            ["💌", "久别重逢", "隔7天后又回来", longestGap, 7],
        ]],
        ["🎉 节日", [
            ["🎄", "圣诞有你", "平安夜或圣诞聊天", on("12-24", "12-25"), 1],
            ["🎆", "一起跨年", "12月31或元旦聊天", on("12-31", "1-1"), 1],
            ["🌹", "情人节", "2月14聊天", on("2-14"), 1],
            ["💗", "520告白", "5月20聊天", on("5-20"), 1],
        ]],
        ["🎲 玩法", [
            ["✍️", "小作文", "你单条500字", stats.maxUserLength, 500],
            ["📜", "长篇回信", "TA单条5000字", stats.maxCharLength, 5000],
            ["🔁", "再来一次", "第一次重roll", stats.maxReroll, 1],
            ["🎰", "精挑细选", "单条重roll10次", stats.maxReroll, 10],
            ["🍀", "一遍就过", "连续30条没重roll", stats.noRerollRun, 30],
        ]],
    ];
}

function showAchievePanel() {
    const groups = achievementList(lastStats);
    const all = groups.flatMap((g) => g[1]);
    const body = groups
        .map(([title, list]) => {
            const badges = list
                .map(([icon, name, rule, value, goal]) => {
                    const done = value >= goal;
                    return `<div class="cs-badge ${done ? "" : "cs-locked"}"><div>${icon}</div>${name}<small>${rule}</small><small>${done ? "已解锁" : `${Math.floor((value / goal) * 100)}%`}</small></div>`;
                })
                .join("");
            return `<div style="margin-top:16px;text-align:left;font-size:13px;font-weight:700;">${title} ${list.filter((x) => x[3] >= x[4]).length}/${list.length}</div><div class="cs-badges">${badges}</div>`;
        })
        .join("");
    const count = all.filter((x) => x[3] >= x[4]).length;
    callGenericPopup(
        `<div id="cs-more-panel"><div style="font-size:17px;font-weight:700;">🏅 成就徽章 ${count}/${all.length}</div>${body}</div>`,
        POPUP_TYPE.TEXT,
        "",
        { okButton: "关闭", allowVerticalScrolling: true },
    );
}

// ============ 📮 聊天周报 ============

// 周一是一周的开始；上周只比到同一个星期几，才公平
function weekRanges(now = new Date()) {
    const day = (offset) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    const passed = (now.getDay() + 6) % 7;
    return {
        thisStart: dateKey(day(-passed)),
        thisEnd: dateKey(day(0)),
        lastStart: dateKey(day(-passed - 7)),
        lastSame: dateKey(day(-7)),
        lastEnd: dateKey(day(-passed - 1)),
    };
}

function buildWeekStats(counted, range) {
    const total = () => ({ messages: 0, words: 0 });
    const result = { now: total(), same: total(), last: total(), top: {} };
    const add = (t, count, length) => {
        t.messages += count;
        t.words += length;
    };
    for (const c of counted) {
        for (const [key, [count, length]] of Object.entries(c.days)) {
            if (key >= range.thisStart && key <= range.thisEnd) {
                add(result.now, count, length);
                const t = result.top[c.avatar] || (result.top[c.avatar] = { name: c.name, avatar: c.avatar, messages: 0 });
                t.messages += count;
            } else if (key >= range.lastStart && key <= range.lastEnd) {
                add(result.last, count, length);
                if (key <= range.lastSame) add(result.same, count, length);
            }
        }
    }
    result.top = Object.values(result.top).sort((a, b) => b.messages - a.messages);
    return result;
}

function weekHtml(w) {
    const diff = w.now.messages - w.same.messages;
    const verdict = diff > 0 ? `比上周同期多聊了 <b>${diff}</b> 条 📈` : diff < 0 ? `比上周同期少聊了 <b>${-diff}</b> 条 📉` : "和上周同期一样多";
    const row = (label, value) => `<div class="cs-stat-row"><div class="cs-label">${label}</div><div class="cs-value">${value}</div></div>`;
    return `<div class="cs-next" style="margin:10px 0;">${verdict}</div>
        ${row("本周消息", `${w.now.messages}<small> 条</small>`)}
        ${row("本周字数", formatWords(w.now.words))}
        ${row("上周同期", `${w.same.messages}<small> 条</small>`)}
        ${row("上周整周", `${w.last.messages}<small> 条</small>`)}
        <div style="margin:14px 0 8px;">本周最常找</div>
        ${w.top.slice(0, 3).map((r, i) => listRow(rankMark(i), r.avatar, escapeText(r.name), `${r.messages}<small> 条</small>`)).join("") || "本周还没聊过"}`;
}

async function showWeekPanel() {
    callGenericPopup(
        `<div id="cs-more-panel"><div style="font-size:17px;font-weight:700;">📮 聊天周报</div><div class="cs-week-body">正在读取…</div></div>`,
        POPUP_TYPE.TEXT,
        "",
        { okButton: "关闭", allowVerticalScrolling: true },
    );
    const $body = $(".cs-week-body").last();
    const range = weekRanges();
    const { chats, failed: listFailed } = await loadCharacterSummaries();
    // 上周以后没动过的档不用读
    const recent = chats.filter((c) => !c.lastMes || dateKey(c.lastMes) >= range.lastStart);
    const { counted, failed } = await loadChatDetails(
        recent,
        (done, total) => $body.text(`正在读取… ${done}/${total}`),
        () => $body[0]?.isConnected,
    );
    if (!$body[0]?.isConnected) return;
    $body.html(failNote(listFailed, failed) + weekHtml(buildWeekStats(counted, range)));
}

// ============ 😴 熬夜提醒 ============

function nightTime() {
    const v = localStorage.getItem("cs-night-time");
    return /^\d{2}:\d{2}$/.test(v) ? v : "00:00";
}

// 从设定时间到早上5点算熬夜
function isLate(now, time) {
    const [h, m] = time.split(":").map(Number);
    const start = h * 60 + m;
    const current = now.getHours() * 60 + now.getMinutes();
    const end = 5 * 60;
    return start < end ? current >= start && current < end : current >= start || current < end;
}

function checkNight() {
    const now = new Date();
    if (!isShown("night") || !isLate(now, nightTime())) return;
    // 一晚上只提醒一次
    const night = new Date(now.getTime() - 5 * 3600000).toDateString();
    if (localStorage.getItem("cs-night-seen") === night) return;
    localStorage.setItem("cs-night-seen", night);
    const pad = (n) => String(n).padStart(2, "0");
    toastr.warning(`已经 ${pad(now.getHours())}:${pad(now.getMinutes())} 啦，早点睡，明天再聊 🌙`, "熬夜提醒", { timeOut: 10000 });
}

$(document).on("change", ".cs-night-time", function () {
    localStorage.setItem("cs-night-time", $(this).val() || "00:00");
    localStorage.removeItem("cs-night-seen");
});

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
        <div class="cs-stat-row" data-key="maxroll" ${isShown("maxroll") ? "" : 'style="display:none;"'}>
            <div class="cs-icon">🎰</div>
            <div class="cs-label">单条最多重roll${stats.maxRerollDate ? `<div style="font-size:11px;opacity:0.6;">${stats.maxRerollDate.getFullYear()}年${stats.maxRerollDate.getMonth() + 1}月${stats.maxRerollDate.getDate()}日</div>` : ""}</div>
            <div class="cs-value">${stats.maxReroll}<small> 次</small></div>
        </div>
        <div class="cs-stat-row" data-key="todayroll" ${isShown("todayroll") ? "" : 'style="display:none;"'}>
            <div class="cs-icon">🔁</div>
            <div class="cs-label">今日重roll</div>
            <div class="cs-value">${stats.todayReroll}<small> 次</small></div>
        </div>
        <div class="cs-stat-row" data-key="avg" ${isShown("avg") ? "" : 'style="display:none;"'}>
            <div class="cs-icon">📏</div>
            <div class="cs-label">平均回复长度<div style="font-size:11px;opacity:0.6;">最近20条 ${stats.recentReply} 字</div></div>
            <div class="cs-value">${stats.avgReply}<small> 字</small></div>
        </div>
        ${compareHtml(stats)}

        ${nextMilestoneHtml(stats.companionDays)}
        ${annivCardHtml(lastCharacter)}
        <div class="cs-more-row" ${["calendar", "hours", "year", "anniv", "model", "achieve", "week", "versus"].some(isShown) ? "" : 'style="display:none;"'}>
            <div class="cs-more-btn" data-tab="calendar" data-key="calendar" ${isShown("calendar") ? "" : 'style="display:none;"'}>📅 聊天日历</div>
            <div class="cs-more-btn" data-tab="hours" data-key="hours" ${isShown("hours") ? "" : 'style="display:none;"'}>⏰ 作息统计</div>
            <div class="cs-more-btn" data-tab="year" data-key="year" ${isShown("year") ? "" : 'style="display:none;"'}>🎁 年度总结</div>
            <div class="cs-more-btn" data-tab="model" data-key="model" ${isShown("model") ? "" : 'style="display:none;"'}>🤖 模型统计</div>
            <div class="cs-more-btn" data-tab="anniv" data-key="anniv" ${isShown("anniv") ? "" : 'style="display:none;"'}>💝 纪念日</div>
            <div class="cs-more-btn" data-tab="achieve" data-key="achieve" ${isShown("achieve") ? "" : 'style="display:none;"'}>🏅 成就徽章</div>
            <div class="cs-more-btn" data-tab="week" data-key="week" ${isShown("week") ? "" : 'style="display:none;"'}>📮 聊天周报</div>
            <div class="cs-more-btn" data-tab="versus" data-key="versus" ${isShown("versus") ? "" : 'style="display:none;"'}>⚔️ 角色对比</div>
        </div>

        ${stats.debugInfo ? `<div style="font-size:11px;opacity:0.6;margin-top:14px;white-space:pre-line;">${stats.debugInfo}</div>` : ""}
      </div>`;

    // 用酒馆自带的弹窗系统显示，兼容性和层级都由酒馆自己保证
    callGenericPopup(html, POPUP_TYPE.TEXT, "", { okButton: "确定", allowVerticalScrolling: true });
    playFestival();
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
        checkAnniversary(character);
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
        checkAnniversary(character);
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
    ["maxroll", "🎰", "单条最多重roll"],
    ["todayroll", "🔁", "今日重roll"],
    ["avg", "📏", "平均回复"],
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

const FEATURE_ITEMS = [
    ["bigdays", "🔍", "天数放大", () => isDaysBig()],
    ["milestone", "🔔", "纪念日提醒", () => isMilestoneEnabled()],
    ["neglect", "💔", "冷落提醒", () => isNeglectEnabled()],
    ["year", "🎁", "年度总结", () => isShown("year")],
    ["festival", "🎄", "节日彩蛋", () => isShown("festival")],
    ["anniv", "💝", "自定义纪念日", () => isShown("anniv")],
    ["reroll", "🎲", "重roll榜", () => isShown("reroll")],
    ["compare", "🗣️", "字数对比", () => isShown("compare")],
    ["model", "🤖", "模型统计", () => isShown("model")],
    ["achieve", "🏅", "成就徽章", () => isShown("achieve")],
    ["night", "😴", "熬夜提醒", () => isShown("night")],
    ["week", "📮", "聊天周报", () => isShown("week")],
    ["mood", "🙂", "心情打卡", () => isShown("mood")],
    ["note", "📝", "聊天小记", () => isShown("note")],
    ["versus", "⚔️", "角色对比", () => isShown("versus")],
];

function renderAuthorPanelInner() {
    const grid = "display:grid;grid-template-columns:repeat(3,1fr);gap:8px;";
    const items = [
        ...STAT_ITEMS.map(([key, icon, label]) => [key, icon, label, isShown(key)]),
        ...FEATURE_ITEMS.map(([key, icon, label, isOn]) => [key, icon, label, isOn()]),
    ];
    const section = (title, on) => {
        const boxes = items.filter((item) => item[3] === on).map(([key, icon, label]) => toggleBox(key, icon, label, on));
        return `<div style="font-size:12px;opacity:0.6;margin-bottom:6px;">${title}</div>
          <div style="${grid}">${boxes.join("") || '<div style="grid-column:1/-1;font-size:12px;opacity:0.5;">（空）</div>'}</div>`;
    };
    return `
        <div style="text-align:left; white-space:pre-line; font-size:13px; line-height:1.6;">
          ${AUTHOR_NOTICE}
        </div>
        <hr style="margin:14px 0; opacity:0.3;"/>
        ${section("已开启（点一下关闭）", true)}
        <hr style="margin:14px 0; opacity:0.3;"/>
        ${section("未开启（点一下开启）", false)}
        ${isShown("night") ? `<hr style="margin:14px 0; opacity:0.3;"/><div style="font-size:13px;">😴 几点以后算熬夜 <input type="time" class="text_pole cs-night-time" value="${nightTime()}" style="width:auto;display:inline-block;"/></div>` : ""}
    `;
}

// 同一行的按钮全关掉时，整行收起
function syncMoreRow() {
    $("#chat-stats-modal .cs-more-row").toggle(["calendar", "hours", "year", "anniv", "model", "achieve", "week", "versus"].some(isShown));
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
        syncMoreRow();
    }
    // 重新排一下上下两部分
    $("#cs-author-panel").html(renderAuthorPanelInner());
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
                        chats.push({ name: c.name, avatar: c.avatar, file: chat.file_name, floors: count, sig, lastMes: parseDate(chat.last_mes) });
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
    if (!m) return name;
    if (!isImported(chat)) return m[1];
    // 导入的档：文件名里是导入时间，要用第一条消息的时间
    const start = chat.start || Object.keys(chat.days || {}).sort()[0];
    return start ? `${start} 开始（导入）` : "导入的聊天";
}

function isImported(chat) {
    return /imported/i.test(chat.file);
}

// 读出导入档最早一条消息的日期，结果记下来，下次不用再读
async function fillStartDates(chats) {
    let cache = {};
    try {
        cache = JSON.parse(localStorage.getItem("cs-chat-start") || "{}");
    } catch (e) {}

    for (const chat of chats.filter(isImported)) {
        const key = `${chat.avatar}/${chat.file}`;
        if (cache[key]) {
            chat.start = cache[key];
            continue;
        }
        try {
            const response = await fetch("/api/chats/get", {
                method: "POST",
                headers: getRequestHeaders(),
                body: JSON.stringify({ ch_name: chat.name, file_name: chat.file.replace(/\.jsonl$/, ""), avatar_url: chat.avatar }),
            });
            if (!response.ok) continue;
            let first = null;
            for (const m of await response.json()) {
                const d = parseDate(m?.send_date);
                if (d && (!first || d < first)) first = d;
            }
            if (first) chat.start = cache[key] = dateKey(first);
        } catch (e) {
            console.error("[聊天统计] 读取导入时间失败:", e);
        }
    }

    try {
        localStorage.setItem("cs-chat-start", JSON.stringify(cache));
    } catch (e) {}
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

// ============ 聊天正文汇总（总字榜 / 年度总结 / 重roll榜共用） ============

const CHAT_CACHE_KEY = "cs-chat-cache2";

function formatWords(n) {
    return n >= 10000 ? `${(n / 10000).toFixed(1)}<small> 万字</small>` : `${n}<small> 字</small>`;
}

function dateKey(d) {
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// 一个聊天档压缩成小结：字数、每天[条数,字数]、重roll次数
function summarizeChat(data) {
    const info = { words: 0, days: {}, rerolls: 0, top: null };
    let greetingPassed = false;
    for (const m of data) {
        if (!m || typeof m.mes !== "string") continue;
        const isGreeting = !greetingPassed && !m.is_user;
        greetingPassed = true;
        info.words += m.mes.length;
        const d = parseDate(m.send_date);
        if (d) {
            const day = info.days[dateKey(d)] || (info.days[dateKey(d)] = [0, 0]);
            day[0]++;
            day[1] += m.mes.length;
        }
        // swipes 里保存着每次重新生成的版本，第一版不算重roll
        const n = !isGreeting && !m.is_user && Array.isArray(m.swipes) ? m.swipes.length - 1 : 0;
        if (n > 0) {
            info.rerolls += n;
            if (!info.top || n > info.top.n) info.top = { n, text: m.mes.replace(/<[^>]*>/g, "").trim().slice(0, 40) };
        }
    }
    return info;
}

// 逐个读取聊天正文；没变过的档直接用缓存
async function loadChatDetails(chats, onProgress, isAlive) {
    let cache = {};
    try {
        cache = JSON.parse(localStorage.getItem(CHAT_CACHE_KEY) || "{}");
        localStorage.removeItem("cs-word-cache"); // 旧版缓存
        localStorage.removeItem("cs-chat-cache");
    } catch (e) {}

    const fresh = {};
    const counted = [];
    let failed = 0;
    let done = 0;
    let next = 0;

    async function worker() {
        while (next < chats.length && isAlive()) {
            const chat = chats[next++];
            const key = `${chat.avatar}/${chat.file}`;
            try {
                let info = cache[key] && cache[key].sig === chat.sig ? cache[key].info : null;
                // 之前没认出时间的档重新读一次
                if (info && !Object.keys(info.days).length) info = null;
                if (!info) {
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
                    info = summarizeChat(data);
                }
                fresh[key] = { sig: chat.sig, info };
                counted.push({ ...chat, ...info });
            } catch (e) {
                failed++;
            }
            onProgress(++done, chats.length);
        }
    }

    // 聊天文件可能很大，一次只读3个
    await Promise.all([worker(), worker(), worker()]);

    try {
        localStorage.setItem(CHAT_CACHE_KEY, JSON.stringify({ ...cache, ...fresh }));
    } catch (e) {}

    return { counted, failed };
}

function failNote(listFailed, failed) {
    const notes = [];
    if (listFailed) notes.push(`有${listFailed}个角色读取失败`);
    if (failed) notes.push(`有${failed}个聊天档读取失败`);
    return notes.length ? `<div style="font-size:12px;opacity:0.6;">${notes.join("，")}，没有算进去</div>` : "";
}

function chatName(c) {
    return `${escapeText(c.name)}<div style="font-size:11px;opacity:0.6;word-break:break-all;">${escapeText(chatLabel(c))}</div>`;
}

async function showDetailRanks($panel) {
    if ($panel.data("detailStarted")) return;
    $panel.data("detailStarted", true);

    const $bodies = $panel.find('.cs-rank-body[data-tab="words"], .cs-rank-body[data-tab="singlewords"], .cs-rank-body[data-tab="reroll"]');
    const { chats, failed: listFailed } = await $panel.data("summary");
    const { counted, failed } = await loadChatDetails(
        chats,
        (done, total) => $bodies.text(`正在读取聊天内容… ${done}/${total}`),
        () => $panel[0].isConnected,
    );
    if (!$panel[0].isConnected) return;

    const note = failNote(listFailed, failed);
    const totals = {};
    for (const c of counted) {
        const t = totals[c.avatar] || (totals[c.avatar] = { name: c.name, avatar: c.avatar, words: 0, rerolls: 0 });
        t.words += c.words;
        t.rerolls += c.rerolls;
    }
    const rank = (list, key, name, right) =>
        rankList(
            list
                .filter((r) => r[key] > 0)
                .sort((a, b) => b[key] - a[key])
                .map((r, i) => listRow(rankMark(i), r.avatar, name(r), right(r))),
        );
    const fill = (tab, html, empty) => $panel.find(`.cs-rank-body[data-tab="${tab}"]`).html(note + (html || empty));
    const plain = (r) => escapeText(r.name);
    const times = (n) => `${n}<small> 次</small>`;

    fill("words", rank(Object.values(totals), "words", plain, (r) => formatWords(r.words)), "还没有读到聊天记录");
    // 只有开场白的档不算
    fill("singlewords", rank(counted.filter((c) => c.floors > 1), "words", chatName, (c) => formatWords(c.words)), "还没有读到聊天记录");

    const byCharacter = rank(Object.values(totals), "rerolls", plain, (r) => times(r.rerolls));
    const byReply = counted
        .filter((c) => c.top)
        .sort((a, b) => b.top.n - a.top.n)
        .slice(0, 5)
        .map((c) => listRow("", c.avatar, `${escapeText(c.name)}<div style="font-size:11px;opacity:0.6;word-break:break-all;">「${escapeText(c.top.text)}…」</div>`, times(c.top.n)))
        .join("");
    fill(
        "reroll",
        byCharacter ? `<div style="margin:6px 0;">按角色</div>${byCharacter}<div style="margin:14px 0 6px;">被重roll最多的回复</div>${byReply}` : "",
        "还没有重roll过 👍",
    );
}

// ============ 🎁 年度总结 ============

// 1月里看的是刚过去的那一年
function summaryYear() {
    const now = new Date();
    return now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear();
}

function buildYearStats(counted, year) {
    const days = {};
    const characters = {};
    let messages = 0;
    let words = 0;
    for (const c of counted) {
        for (const [key, [count, length]] of Object.entries(c.days)) {
            if (!key.startsWith(`${year}-`)) continue;
            days[key] = (days[key] || 0) + count;
            const t = characters[c.avatar] || (characters[c.avatar] = { name: c.name, avatar: c.avatar, messages: 0 });
            t.messages += count;
            messages += count;
            words += length;
        }
    }
    const busiest = Object.entries(days).sort((a, b) => b[1] - a[1])[0] || null;
    return {
        messages,
        words,
        activeDays: Object.keys(days).length,
        longestStreak: computeLongestStreak(new Set(Object.keys(days).map((k) => new Date(`${k}T12:00:00`).toDateString()))),
        busiest,
        top: Object.values(characters).sort((a, b) => b.messages - a.messages),
    };
}

function yearHtml(s, year) {
    if (!s.messages) return `${year}年还没有聊天记录`;
    const row = (label, value) => `<div class="cs-stat-row"><div class="cs-label">${label}</div><div class="cs-value">${value}</div></div>`;
    const [, month, day] = s.busiest[0].split("-").map(Number);
    return `${row("聊过天的日子", `${s.activeDays}<small> 天</small>`)}
        ${row("最长连续", `${s.longestStreak}<small> 天</small>`)}
        ${row("双方消息", `${s.messages}<small> 条</small>`)}
        ${row("聊天字数", formatWords(s.words))}
        ${row(`最热闹的一天<div style="font-size:11px;opacity:0.6;">${month}月${day}日</div>`, `${s.busiest[1]}<small> 条</small>`)}
        ${row("聊过的角色", `${s.top.length}<small> 个</small>`)}
        <div style="margin:14px 0 8px;">年度陪伴 TOP3</div>
        ${s.top.slice(0, 3).map((r, i) => listRow(rankMark(i), r.avatar, escapeText(r.name), `${r.messages}<small> 条</small>`)).join("")}`;
}

async function showYearPanel() {
    const year = summaryYear();
    callGenericPopup(
        `<div id="cs-more-panel"><div style="font-size:18px;font-weight:700;margin-bottom:10px;">🎁 ${year} 年度总结</div><div class="cs-year-body">正在翻聊天记录…</div></div>`,
        POPUP_TYPE.TEXT,
        "",
        { okButton: "关闭", allowVerticalScrolling: true },
    );
    const $body = $(".cs-year-body").last();
    const { chats, failed: listFailed } = await loadCharacterSummaries();
    const { counted, failed } = await loadChatDetails(
        chats,
        (done, total) => $body.text(`正在翻聊天记录… ${done}/${total}`),
        () => $body[0]?.isConnected,
    );
    if (!$body[0]?.isConnected) return;
    $body.html(failNote(listFailed, failed) + yearHtml(buildYearStats(counted, year), year));
}

// ============ 🎄 节日彩蛋 ============

const FESTIVALS = {
    "1-1": ["🎆", "✨", "🎉"],
    "2-14": ["💗", "🌹", "💕"],
    "5-20": ["💗", "💌", "💕"],
    "10-31": ["🎃", "🦇", "👻"],
    "12-24": ["❄️", "❄️", "🎄"],
    "12-25": ["❄️", "🎁", "🎄"],
    "12-31": ["🎆", "✨", "🎉"],
};

function playFestival() {
    if (!isShown("festival")) return;
    const now = new Date();
    const icons = FESTIVALS[`${now.getMonth() + 1}-${now.getDate()}`];
    if (!icons) return;
    setTimeout(() => {
        const $popup = $("#chat-stats-modal").closest(".popup");
        if (!$popup.length || $popup.children(".cs-festival").length) return;
        const flakes = Array.from({ length: 18 }, (_, i) => {
            const style = `left:${(i * 37) % 96}%;font-size:${11 + (i % 4) * 3}px;animation-duration:${4 + (i % 5)}s;animation-delay:${(i % 9) * 0.4}s;`;
            return `<span style="${style}">${icons[i % icons.length]}</span>`;
        }).join("");
        const $layer = $(`<div class="cs-festival" aria-hidden="true">${flakes}</div>`);
        $popup.append($layer);
        setTimeout(() => $layer.remove(), 14000); // 飘一会儿就收掉
    }, 100);
}

// ============ 💝 自定义纪念日 ============

function getAnnivs(character) {
    try {
        const list = JSON.parse(localStorage.getItem(`cs-anniv-${character.avatar}`) || "[]");
        return Array.isArray(list) ? list : [];
    } catch (e) {
        return [];
    }
}

function setAnnivs(character, list) {
    localStorage.setItem(`cs-anniv-${character.avatar}`, JSON.stringify(list));
}

// 每年重复；2月29日在平年按2月28日算
function annivInfo(dateStr, now = new Date()) {
    const [y, m, d] = dateStr.split("-").map(Number);
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const inYear = (year) => new Date(year, m - 1, Math.min(d, new Date(year, m, 0).getDate()));
    let next = inYear(today.getFullYear());
    if (next < today) next = inYear(today.getFullYear() + 1);
    const start = new Date(y, m - 1, d);
    return {
        left: Math.round((next - today) / 86400000),
        passed: Math.round((today - start) / 86400000),
        years: next.getFullYear() - y,
    };
}

function annivText(item) {
    const { left, passed, years } = annivInfo(item.date);
    const name = escapeText(item.name);
    if (passed < 0) return `距离「${name}」还有 <b>${-passed}</b> 天`;
    if (left === 0) return `今天是「${name}」${years > 0 ? ` <b>${years}</b> 周年` : ""} 🎉`;
    return `「${name}」已经 <b>${passed}</b> 天，距离下次还有 <b>${left}</b> 天`;
}

// 统计卡上只显示最近的一个
function annivCardHtml(character) {
    if (!character) return "";
    const list = getAnnivs(character);
    if (!list.length) return "";
    const wait = (item) => {
        const { left, passed } = annivInfo(item.date);
        return passed < 0 ? -passed : left;
    };
    const nearest = [...list].sort((a, b) => wait(a) - wait(b))[0];
    return `<div class="cs-next" data-key="anniv" ${isShown("anniv") ? "" : 'style="display:none;"'}>💝 ${annivText(nearest)}</div>`;
}

function annivListHtml() {
    const list = getAnnivs(lastCharacter);
    if (!list.length) return `<div style="opacity:.6;margin:10px 0;">还没有添加纪念日</div>`;
    return list
        .map((item, i) => `<div class="cs-stat-row"><div class="cs-label" style="font-size:13px;">${annivText(item)}<div style="font-size:11px;opacity:0.6;">${escapeText(item.date)}</div></div><div class="cs-anniv-del" data-index="${i}" style="cursor:pointer;padding:4px 8px;">🗑️</div></div>`)
        .join("");
}

function showAnnivPanel() {
    if (!lastCharacter) return;
    const input = "width:100%;box-sizing:border-box;margin-bottom:8px;";
    callGenericPopup(
        `<div id="cs-more-panel">
            <div style="font-size:17px;font-weight:700;margin-bottom:10px;">💝 和${escapeText(lastCharacter.name)}的纪念日</div>
            <div class="cs-anniv-list">${annivListHtml()}</div>
            <input class="text_pole cs-anniv-name" maxlength="20" placeholder="名字，比如：他的生日" style="${input}margin-top:12px;"/>
            <input class="text_pole cs-anniv-date" type="date" style="${input}"/>
            <div class="cs-more-row"><div class="cs-anniv-add cs-action">添加</div></div>
        </div>`,
        POPUP_TYPE.TEXT,
        "",
        { okButton: "关闭", allowVerticalScrolling: true },
    );
}

// 添加/删除后，同时刷新列表和统计卡
function refreshAnniv() {
    $(".cs-anniv-list").html(annivListHtml());
    $('#chat-stats-modal .cs-next[data-key="anniv"]').remove();
    $("#chat-stats-modal .cs-more-row").before(annivCardHtml(lastCharacter));
}

$(document).on("click", ".cs-anniv-add", function () {
    const $panel = $(this).closest("#cs-more-panel");
    const name = String($panel.find(".cs-anniv-name").val()).trim();
    const date = String($panel.find(".cs-anniv-date").val());
    if (!name || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        toastr.warning("名字和日期都要填");
        return;
    }
    setAnnivs(lastCharacter, [...getAnnivs(lastCharacter), { name, date }]);
    $panel.find(".cs-anniv-name, .cs-anniv-date").val("");
    refreshAnniv();
});

$(document).on("click", ".cs-anniv-del", function () {
    const index = Number($(this).attr("data-index"));
    setAnnivs(lastCharacter, getAnnivs(lastCharacter).filter((_, i) => i !== index));
    refreshAnniv();
});

// 当天打开聊天时提醒一次
function checkAnniversary(character) {
    if (!isShown("anniv") || !character) return;
    const key = `cs-anniv-seen-${character.avatar}`;
    const today = dateKey(new Date());
    let seen = {};
    try {
        seen = JSON.parse(localStorage.getItem(key) || "{}");
    } catch (e) {}
    for (const item of getAnnivs(character)) {
        const id = `${item.name}|${item.date}`;
        const { left, passed } = annivInfo(item.date);
        if (left !== 0 || passed < 0 || seen[id] === today) continue;
        toastr.success(`今天是和 ${character.name} 的「${item.name}」🎉`, "纪念日", { timeOut: 8000, escapeHtml: true });
        seen[id] = today;
        localStorage.setItem(key, JSON.stringify(seen));
    }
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
          <div class="cs-rank-tab" data-tab="floors" data-span="2" style="grid-column:span 2;${boxStyle(true)}">🏆 总楼榜</div>
          <div class="cs-rank-tab" data-tab="single" data-span="2" style="grid-column:span 2;${boxStyle(false)}">📚 单档榜</div>
          <div class="cs-rank-tab" data-tab="neglect" data-span="2" style="grid-column:span 2;${boxStyle(false)}">💔 冷落榜</div>
          <div class="cs-rank-tab" data-tab="words" data-span="${isShown("reroll") ? 2 : 3}" style="grid-column:span ${isShown("reroll") ? 2 : 3};${boxStyle(false)}">🔤 总字榜</div>
          <div class="cs-rank-tab" data-tab="singlewords" data-span="${isShown("reroll") ? 2 : 3}" style="grid-column:span ${isShown("reroll") ? 2 : 3};${boxStyle(false)}">📝 单档字榜</div>
          ${isShown("reroll") ? `<div class="cs-rank-tab" data-tab="reroll" data-span="2" style="grid-column:span 2;${boxStyle(false)}">🎲 重roll榜</div>` : ""}
        </div>
        <div class="cs-rank-body" data-tab="floors">正在读取…</div>
        <div class="cs-rank-body" data-tab="single" style="display:none;">正在读取…</div>
        <div class="cs-rank-body" data-tab="neglect" style="display:none;">正在读取…</div>
        <div class="cs-rank-body" data-tab="words" style="display:none;">正在读取…</div>
        <div class="cs-rank-body" data-tab="singlewords" style="display:none;">正在读取…</div>
        <div class="cs-rank-body" data-tab="reroll" style="display:none;">正在读取…</div>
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

    const buildSingle = () => rankList(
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
    $panel.find('.cs-rank-body[data-tab="single"]').html(note + (buildSingle() || "还没有读到聊天记录"));
    if (chats.some((c) => isImported(c) && c.floors > 1)) {
        fillStartDates(chats.filter((c) => c.floors > 1)).then(() => {
            $panel.find('.cs-rank-body[data-tab="single"]').html(note + buildSingle());
        });
    }
    $panel.find('.cs-rank-body[data-tab="neglect"]').html(note + (neglectHtml || `没有超过${NEGLECT_THRESHOLD_DAYS}天没聊的角色 👍`));
}

$(document).on("click", ".cs-rank-tab", function () {
    const tab = $(this).attr("data-tab");
    $(".cs-rank-tab").each(function () {
        const span = $(this).attr("data-span");
        $(this).attr("style", `grid-column:span ${span};` + boxStyle($(this).attr("data-tab") === tab));
    });
    $(".cs-rank-body").hide();
    $(`.cs-rank-body[data-tab="${tab}"]`).show();
    if (["words", "singlewords", "reroll"].includes(tab)) showDetailRanks($("#cs-rank-panel"));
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
    const diary = getDiary();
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
        const key = dateKey(new Date(year, month, day));
        const mood = isShown("mood") ? diary[key]?.mood || "" : "";
        const noted = isShown("note") && diary[key]?.note ? "cs-noted" : "";
        cells += `<div class="cs-cal-day cs-lv${level} ${noted}" data-day="${key}" data-info="${month + 1}月${day}日 · ${count} 条"><span>${day}<em>${mood}</em></span></div>`;
    }

    const nav = (step, text, off) => `<div class="cs-cal-nav ${off ? "cs-off" : ""}" data-month="${index + step}">${text}</div>`;
    return `<div class="cs-cal-head">${nav(-1, "‹", index <= indexOf(stats.firstDate))}<div>${year}年${month + 1}月</div>${nav(1, "›", index >= indexOf(stats.lastDate))}</div>
        <div class="cs-cal-grid">${cells}</div>
        <div class="cs-cal-info">本月聊了 ${activeDays} 天，共 ${monthCount} 条（点日期看当天、记心情）</div>`;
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
    if (tab === "year") return void showYearPanel();
    if (tab === "anniv") return void showAnnivPanel();
    if (tab === "model") return void showModelPanel();
    if (tab === "achieve") return void showAchievePanel();
    if (tab === "week") return void showWeekPanel();
    if (tab === "versus") return void showVersusPanel();
    diaryCharacter = lastCharacter;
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
    $(this).closest(".cs-more-body").find(".cs-cal-info").html(`<div>${$(this).attr("data-info")}</div>${diaryEditorHtml($(this).attr("data-day"))}`);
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

        context.eventSource.on(context.event_types.MESSAGE_SENT, checkNight);
        context.eventSource.on(context.event_types.CHAT_CHANGED, function () {
            const ctx = getContext();
            const chat = ctx.chat || [];
            if (chat.length === 0) return;
            const character = ctx.characters?.[ctx.characterId];
            if (!character) return;
            const stats = buildStats(chat, character);
            checkMilestone(character, stats.companionDays);
        checkAnniversary(character);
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
