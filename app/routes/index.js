const express = require('express');
const router = express.Router();
const { getWord, getPhrase, getAllVideos } = require('../lib/get');

const MAX_QUERY_LEN = 100;

/* GET all videos metadata (for All VODs browse mode) */
router.get('/api/videos', function(req, res) {
  res.set('Cache-Control', 'public, max-age=3600');
  return res.json(getAllVideos());
});

/* GET query */
router.get('/:query', function(req, res) {
  const start = Date.now();
  const query = (req.params.query || '').trim();

  if (!query || query.length > MAX_QUERY_LEN) {
    return res.status(400).json({ error: 'Invalid query length' });
  }

  const hasSpace = query.includes(' ');
  const results = hasSpace ? getPhrase(query) : getWord(query);
  let numResults = 0;
  let numVideos = 0;

  if (results.segments) {
    const values = Object.values(results.segments);
    numVideos = values.length;
    numResults = values.reduce((acc, segs) => acc + segs.length, 0);
  }

  const end = Date.now();
  logResults(end - start, query, numResults, numVideos);

  res.set('Cache-Control', 'public, max-age=3600');
  return res.json(results);
});

function logResults(timeTaken, query, numResults, numVideos) {
  const timestamp = new Date().toLocaleString();
  const col1 = `${timeTaken}ms`.padStart(5);
  const col2 = `${query}`.padEnd(50);
  const col3 = `${numResults} results`.padStart(15);
  const col4 = `${numVideos} videos`.padStart(15);
  console.log(`${timestamp} | ${col1} | ${col2} | ${col3} | ${col4} |`);
}

module.exports = router;
