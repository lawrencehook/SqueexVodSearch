const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(path.join(__dirname, '..', 'data', 'squeex.db'), { readonly: true });

// Cache meta (small — vid, title, upload_date, duration, wpm for all videos)
const meta = {};
let minUploadDate = Infinity;
let maxUploadDate = -Infinity;
let totalWordsAll = 0;
let totalDurationAll = 0;

for (const row of db.prepare(
	"SELECT vid, title, upload_date, length(full_text) - length(replace(full_text, ' ', '')) AS words, substr(idx_to_time, -32) AS tail FROM videos"
).iterate()) {
	const yyyymmdd = row.upload_date.toString();
	const year  = Number(yyyymmdd.substring(0, 4));
	const month = Number(yyyymmdd.substring(4, 6));
	const day   = Number(yyyymmdd.substring(6, 8));
	const dateObj = new Date(Date.UTC(year, month - 1, day));
	const ts = dateObj.getTime();
	if (ts < minUploadDate) minUploadDate = ts;
	if (ts > maxUploadDate) maxUploadDate = ts;

	const durMatch = row.tail ? row.tail.match(/:\s*(\d+)\s*\}$/) : null;
	const duration = durMatch ? Number(durMatch[1]) : 0;
	const words = Number(row.words) || 0;
	const wpm = duration >= 60 && words > 0 ? Math.round(words / (duration / 60)) : 0;

	if (duration >= 60 && words > 0) {
		totalWordsAll += words;
		totalDurationAll += duration;
	}

	meta[row.vid] = {
		title: row.title,
		upload_date: dateObj,
		duration,
		wpm,
	};
}

const channelAvgWpm = totalDurationAll > 0 ? Math.round(totalWordsAll / (totalDurationAll / 60)) : 0;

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
const stmtPhraseAll = db.prepare('SELECT vid, full_text, idx_to_time FROM videos WHERE instr(full_text, ?) > 0');
const stmtVideoById = db.prepare('SELECT vid, segments FROM videos WHERE vid = ?');
const stmtVideoWord = db.prepare(
	'SELECT w.segment_indexes, v.segments FROM word_map w JOIN videos v ON w.vid = v.vid WHERE w.word = ? AND w.vid = ?'
);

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
	const normalized = word
		.trim()
		.toLowerCase()
		.replace(/[\u2018\u2019]/g, "'")
		.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
	if (!normalized) {
		return { word: '', segments: {}, meta: {}, dateRange, updatedAt };
	}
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

	for (const row of stmtPhraseAll.iterate(normalized)) {
		const text = row.full_text;
		if (!text) continue;

		const indices = Array.from(text.matchAll(regex)).map(m => m.index);
		if (indices.length === 0) continue;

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

	return { word: normalized, segments: segmentData, meta: pickMeta(segmentData), dateRange, updatedAt };
}

function getAllVideos() {
	return { meta, dateRange, updatedAt };
}

function computeMattr(tokens, windowSize, stride) {
	const n = tokens.length;
	if (n < windowSize) return null;
	let totalUnique = 0;
	let chunks = 0;
	for (let start = 0; start <= n - windowSize; start += stride) {
		const seen = new Set();
		for (let i = start; i < start + windowSize; i++) {
			seen.add(tokens[i]);
		}
		totalUnique += seen.size;
		chunks += 1;
	}
	return chunks > 0 ? Math.round((totalUnique / chunks) * 10) / 10 : null;
}

function getVideoAnalytics(vid) {
	const m = meta[vid];
	if (!m) return null;
	const row = stmtVideoById.get(vid);
	if (!row) return null;

	const segments = row.segments ? JSON.parse(row.segments) : [];
	const duration = m.duration || (segments.length ? Number(segments[segments.length - 1][0]) : 0);

	// Choose clean bucket size (~30-60 buckets across VOD)
	let bucketSec = 300;
	if (duration <= 2700) bucketSec = 60;
	else if (duration <= 5400) bucketSec = 120;
	else if (duration <= 10800) bucketSec = 180;
	else if (duration <= 21600) bucketSec = 300;
	else bucketSec = 600;

	const numBuckets = Math.max(1, Math.ceil(duration / bucketSec));
	const buckets = Array.from({ length: numBuckets }, (_, i) => ({
		start: i * bucketSec,
		end: Math.min((i + 1) * bucketSec, duration || (i + 1) * bucketSec),
		words: 0,
		segs: 0,
		sample: '',
		tokens: [],
	}));

	const allTokens = [];
	const uniqueAll = new Set();

	for (const seg of segments) {
		if (!Array.isArray(seg) || seg.length < 2) continue;
		const sec = Number(seg[0]) || 0;
		const text = typeof seg[1] === 'string' ? seg[1] : '';
		const bi = Math.min(numBuckets - 1, Math.max(0, Math.floor(sec / bucketSec)));
		const b = buckets[bi];
		const trimmed = text.trim();
		if (!trimmed) continue;
		b.words += trimmed.split(/\s+/).length;
		b.segs += 1;
		if (!b.sample || (b.sample.length < 40 && trimmed.length > b.sample.length)) {
			b.sample = trimmed.length > 90 ? trimmed.slice(0, 87) + '...' : trimmed;
		}
		const alpha = trimmed.toLowerCase().match(/[a-z]+/g);
		if (alpha) {
			for (const tok of alpha) {
				b.tokens.push(tok);
				allTokens.push(tok);
				uniqueAll.add(tok);
			}
		}
	}

	const vocabScore = computeMattr(allTokens, 500, 250);
	let peakBucket = null;
	let quietBucket = null;
	let peakVocabBucket = null;
	let lowVocabBucket = null;
	let vocabSum = 0;
	let vocabCnt = 0;

	const pacing = buckets.map(b => {
		const span = Math.max(b.end - b.start, 1);
		const wpm = Math.round(b.words / (span / 60));
		const vocab = computeMattr(b.tokens, 100, 50);
		const item = { start: b.start, end: b.end, wpm, words: b.words, vocab, sample: b.sample };
		if (span >= bucketSec * 0.5) {
			if (!peakBucket || wpm > peakBucket.wpm) peakBucket = item;
			if (wpm > 0 && (!quietBucket || wpm < quietBucket.wpm)) quietBucket = item;
			if (vocab !== null) {
				vocabSum += vocab;
				vocabCnt += 1;
				if (!peakVocabBucket || vocab > peakVocabBucket.vocab) peakVocabBucket = item;
				if (!lowVocabBucket || vocab < lowVocabBucket.vocab) lowVocabBucket = item;
			}
		}
		return item;
	});

	const avgBucketVocab = vocabCnt > 0 ? Math.round((vocabSum / vocabCnt) * 10) / 10 : null;

	return {
		vid,
		title: m.title,
		upload_date: m.upload_date,
		duration,
		wpm: m.wpm,
		channelAvgWpm,
		vocabScore,
		uniqueWords: uniqueAll.size,
		totalTokens: allTokens.length,
		avgBucketVocab,
		bucketSec,
		peakBucket,
		quietBucket,
		peakVocabBucket,
		lowVocabBucket,
		pacing,
	};
}

function getVideoWord(vid, word) {
	const normalized = (word || '')
		.trim()
		.toLowerCase()
		.replace(/[\u2018\u2019]/g, "'")
		.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
	if (!normalized) return { vid, word: '', segments: [] };

	const row = stmtVideoWord.get(normalized, vid);
	if (!row) return { vid, word: normalized, segments: [] };

	const indexes = JSON.parse(row.segment_indexes);
	indexes.sort((a, b) => a - b);
	const allSegments = JSON.parse(row.segments);
	const matched = [];
	for (const idx of indexes) {
		if (idx >= 0 && idx < allSegments.length) {
			matched.push(allSegments[idx]);
		}
	}
	return { vid, word: normalized, segments: matched };
}

module.exports = {
	getWord,
	getPhrase,
	getAllVideos,
	getVideoAnalytics,
	getVideoWord,
};
