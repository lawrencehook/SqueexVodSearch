const createError = require('http-errors');
const express = require('express');
const cors = require('cors');
const router = require('./routes/index');

const app = express();

app.disable('x-powered-by');
app.use(cors());
app.use('/', router);

// catch 404 and forward to error handler
app.use(function(req, res, next) {
  next(createError(404));
});

// error handler
app.use(function(err, req, res, next) {
  res.status(err.status || 500);
  res.json({});
});

module.exports = app;
