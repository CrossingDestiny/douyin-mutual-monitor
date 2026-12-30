// ==UserScript==
// @name         抖音互关取关检测
// @namespace    https://github.com/CrossingDestiny/douyin-mutual-monitor
// @version      1.1.0
// @description  网页端粉丝列表加载不全，改为读取抖音关注列表并本地备份：记录每个关注对象是否与你互相关注，对比历史找出原来互相关注、后来变成「已关注」的人（对方取关了你）以及改过名的人；保留昵称 / 抖音号 / 个人主页链接；新增「不再关注」名单标签页，可单独查看已不在关注列表的人；新增「不再关注」名单标签页，可单独查看已不在关注列表的人；支持导入导出 JSON、CSV
// @author       CrossingDestiny
// @homepageURL  https://github.com/CrossingDestiny/douyin-mutual-monitor
// @supportURL   https://github.com/CrossingDestiny/douyin-mutual-monitor/issues
// @downloadURL  https://raw.githubusercontent.com/CrossingDestiny/douyin-mutual-monitor/main/douyin-mutual-monitor.user.js
// @updateURL    https://raw.githubusercontent.com/CrossingDestiny/douyin-mutual-monitor/main/douyin-mutual-monitor.meta.js
// @match        https://www.douyin.com/*
// @run-at       document-start
// @noframes
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @license      MIT
// ==/UserScript==
