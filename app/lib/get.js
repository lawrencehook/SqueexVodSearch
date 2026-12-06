const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(path.join(__dirname, '..', 'data', 'squeex.db'), { readonly: true });

// Cache meta (small — vid, title, upload_date for all videos)
const meta = {};
let minUploadDate = Infinity;
let maxUploadDate = -Infinity;

for (const row of db.prepare('SELECT vid, title, upload_date FROM videos').iterate()) {
	const yyyymmdd = row.upload_date.toString();
	const year  = Number(yyyymmdd.substring(0, 4));
	const month = Number(yyyymmdd.substring(4, 6));
	const day   = Number(yyyymmdd.substring(6, 8));
	const dateObj = new Date(Date.UTC(year, month - 1, day));
	const ts = dateObj.getTime();
	if (ts < minUploadDate) minUploadDate = ts;
	if (ts > maxUploadDate) maxUploadDate = ts;

	meta[row.vid] = {
		title: row.title,
		upload_date: dateObj,
	};
}

const dateRange = Number.isFinite(minUploadDate)
	? [new Date(minUploadDate), new Date(maxUploadDate)]
	: null;

// Cache updatedAt
const updatedAtRow = db.prepare("SELECT value FROM info WHERE key = 'updatedAt'").get();
const updatedAt = updatedAtRow ? updatedAtRow.value : '';

// Prepared statements
const stmtWordJoin = db.prepare(
	'SELECT w.vid, w.segment_indexes, v.segments FROM word_map w JOIN videos v ON w.vid = v.vid WHERE w.word = ?'
);
const stmtWordVids = db.prepare('SELECT vid FROM word_map WHERE word = ?');
const stmtPhraseAll = db.prepare('SELECT vid, full_text, idx_to_time FROM videos WHERE instr(full_text, ?) > 0');
const stmtVideoById = db.prepare('SELECT vid, full_text, idx_to_time FROM videos WHERE vid = ? AND instr(full_text, ?) > 0');

// https://stackoverflow.com/questions/3446170/escape-string-for-use-in-javascript-regex
function escapeRegExp(string) {
	return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function pickMeta(segmentData) {
	const filtered = {};
	for (const vid of Object.keys(segmentData)) {
		if (meta[vid]) filtered[vid] = meta[vid];
	}
	return filtered;
}

function getWord(word) {
	const normalized = word.trim().toLowerCase();
	const rows = stmtWordJoin.all(normalized);
	const segmentData = {};

	for (const row of rows) {
		const indexes = JSON.parse(row.segment_indexes);
		indexes.sort((a, b) => a - b);
		const allSegments = JSON.parse(row.segments);
		const matched = [];
		for (const idx of indexes) {
			if (idx >= 0 && idx < allSegments.length) {
				matched.push(allSegments[idx]);
			}
		}
		if (matched.length > 0) {
			segmentData[row.vid] = matched;
		}
	}

	return { word: normalized, segments: segmentData, meta: pickMeta(segmentData), dateRange, updatedAt };
}

function getPhrase(phrase) {
	const normalized = phrase.trim().toLowerCase();
	const regex = new RegExp(escapeRegExp(normalized), 'gi');
	const segmentData = {};

	// Pre-filter candidate video IDs via word_map for tokens present in the index
	const tokens = [...new Set(normalized.split(/\s+/).filter(Boolean))];
	let candidateVids = null;
	for (const tok of tokens) {
		const vidRows = stmtWordVids.all(tok);
		if (vidRows.length === 0) continue; // stopword or partial token; skip from pre-filter
		const tokSet = new Set(vidRows.map(r => r.vid));
		if (candidateVids === null) {
			candidateVids = tokSet;
		} else {
			for (const v of candidateVids) {
				if (!tokSet.has(v)) candidateVids.delete(v);
			}
		}
		if (candidateVids.size === 0) break;
	}

	function extractFromRow(row) {
		const text = row.full_text;
		if (!text) return;

		const indices = Array.from(text.matchAll(regex)).map(m => m.index);
		if (indices.length === 0) return;

		const idx_to_time = JSON.parse(row.idx_to_time);

		const segments = indices.map(index => {
			let dec = 0;
			while (index - dec > 0 && !((index - dec) in idx_to_time)) {
				dec += 1;
			}

			let inc = normalized.length;
			while (index + inc < text.length && !((index + inc) in idx_to_time)) {
				inc += 1;
			}

			const startIndex = index - dec;
			const endIndex = index + inc;

			const startTime = idx_to_time[startIndex] || 0;
			const segmentPhrase = text.substring(startIndex, endIndex).trim();

			return [startTime, segmentPhrase];
		});

		if (segments.length > 0) segmentData[row.vid] = segments;
	}

	if (candidateVids !== null) {
		for (const vid of candidateVids) {
			const row = stmtVideoById.get(vid, normalized);
			if (row) extractFromRow(row);
		}
	} else {
		for (const row of stmtPhraseAll.iterate(normalized)) {
			extractFromRow(row);
		}
	}

	return { word: normalized, segments: segmentData, meta: pickMeta(segmentData), dateRange, updatedAt };
}

module.exports = {
	getWord,
	getPhrase,
};
