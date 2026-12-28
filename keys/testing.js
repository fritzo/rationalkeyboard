/**
 * Active unit testing.
 * (see notesting.js for inactive testing)
 *
 * Copyright (c) 2012, Fritz Obermeyer
 * Dual licensed under the MIT or GPL Version 2 licenses.
 * http://www.opensource.org/licenses/MIT
 * http://www.opensource.org/licenses/GPL-2.0
 */

var testing = false;

/** @const */
var test = function (title, callback) {
  callback = callback || function(){ globalEval(title); };
  callback.title = title;
  test._all.push(callback);
};
test._all = [];
test.runAll = function (onExit) {

  var logEl = document.createElement('div');
  logEl.id = 'testLog';
  Object.assign(logEl.style, {
    position: 'absolute',
    width: '100%',
    top: '0%',
    left: '0%',
    textAlign: 'left',
    color: 'black',
    backgroundColor: 'white',
    border: 'solid 8px white',
    fontSize: '10pt',
    fontFamily: 'Courier,Courier New,Nimbus Mono L,fixed,monospace',
    zIndex: '99'
  });
  document.body.appendChild(logEl);

  var oldLog = log;
  log = function (message) {
    var pre = document.createElement('pre');
    pre.textContent = message;
    logEl.appendChild(pre);
    oldLog(message);
  };

  if (onExit !== undefined) {

    Object.assign(logEl.style, {
      width: '80%',
      left: '10%',
      borderRadius: '16px'
    });

    var shadowEl = document.createElement('div');
    Object.assign(shadowEl.style, {
      position: 'fixed',
      width: '100%',
      height: '100%',
      top: '0%',
      left: '0%',
      backgroundColor: 'black',
      opacity: '0.5',
      zIndex: '98'
    });
    shadowEl.title = 'click to exit test results';
    shadowEl.addEventListener('click', function () {
      logEl.remove();
      shadowEl.remove();
      testing = false;
      log = oldLog;
      onExit();
    });
    document.body.appendChild(shadowEl);
  }

  log('[ Running ' + test._all.length + ' unit tests ]');
  testing = true;

  var failed = [];
  for (var i = 0; i < test._all.length; ++i) {
    var callback = test._all[i];
    try {
      callback(logEl);
    }
    catch (err) {
      log('FAILED ' + callback.title + '\n  ' + err);
      failed.push(callback);
    }
  }

  if (failed.length) {
    log('[ failed ' + failed.length + ' tests ]');
    Object.assign(logEl.style, {
      backgroundColor: '#ffaaaa',
      borderColor: '#ffaaaa'
    });
  } else {
    log('[ passed all tests :) ]');
    Object.assign(logEl.style, {
      backgroundColor: '#aaffaa',
      borderColor: '#aaffaa'
    });
  }

  // call all failed tests to get stack traces
  for (var i = 0; i < failed.length; ++i) {
    (function(i){
      setTimeout(failed[i], 0);
    })(i);
  }
};
