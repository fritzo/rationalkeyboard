/**
 * Rational numbers.
 *
 * Copyright (c) 2012, Fritz Obermeyer
 * Dual licensed under the MIT or GPL Version 2 licenses.
 * http://www.opensource.org/licenses/MIT
 * http://www.opensource.org/licenses/GPL-2.0
 */

/**
 * @param {number}
 * @param {number}
 * @returns {number}
 */
var gcd = function (a,b)
{
  if (testing) {
    assert(a >= 0, 'gcd arg 1 is not positive: ' + a);
    assert(b >= 0, 'gcd arg 2 is not positive: ' + b);
    assert(a % 1 === 0, 'gcd arg 1 is not an integer: ' + a);
    assert(b % 1 === 0, 'gcd arg 2 is not an integer: ' + b);
  }

  if (b > a) { var temp = a; a = b; b = temp; }
  if (b === 0) return 1; // gcd(0,anything) = 0

  while (true) {
    a %= b;
    if (a === 0) return b;
    b %= a;
    if (b === 0) return a;
  }
};

/**
 * @param {number}
 * @param {number}
 * @returns {number}
 */
var lcm = function (a,b) {
  return a * b / gcd(a,b);
};

test('assert(gcd(0,0) === 1)');
test('assert(gcd(1,1) === 1)');
test('assert(gcd(1,2) === 1)');
test('assert(gcd(2,2) === 2)');
test('assert(gcd(4,6) === 2)');
test('assert(gcd(0,7) === 1)');

//------------------------------------------------------------------------------
// Rational numbers (more precisely, extended nonnegative rational pairs)

/**
 * @constructor
 * @param {number}
 * @param {number}
 */
var Rational = function (m,n) {
  if (testing) {
    assert(0 <= m && m % 1 == 0, 'invalid numer: ' + m);
    assert(0 <= n && n % 1 == 0, 'invalid denom: ' + n);
    assert(m || n, '0/0 is not a Rational');
  }

  /**
   * @const
   * @type {number}
   */
  var g = gcd(m,n);
  /**
   * @const
   * @type {number}
   */
  this.numer = m / g;
  /**
   * @const
   * @type {number}
   */
  this.denom = n / g;

  if (testing) {
    assert(this.numer % 1 === 0, 'bad Rational.numer: ' + this.numer);
    assert(this.denom % 1 === 0, 'bad Rational.denom: ' + this.denom);
  }
};

Rational.prototype = {

  /** @returns {string} */
  toString: function () {
    //return this.denom === 1 ? this.numer : this.numer + '/' + this.denom;
    return this.numer + '/' + this.denom;
  },

  /** @returns {number} */
  toNumber: function () {
    return this.numer / this.denom;
  },

  /** @returns {Rational} */
  inv: function () {
    return new Rational(this.denom, this.numer);
  },

  /** @returns {number} */
  norm: function () {
    return Math.sqrt(this.numer * this.numer + this.denom * this.denom);
  }
};

/** 
 * @const
 * @type {Rational}
 */
Rational.ZERO = new Rational(0,1);

/** 
 * @const
 * @type {Rational}
 */
Rational.INF = new Rational(1,0);

/** 
 * @const
 * @type {Rational}
 */
Rational.ONE = new Rational(1,1);

/**
 * @param {Rational}
 * @param {Rational}
 * @returns {Rational}
 */
Rational.mul = function (lhs, rhs) {
  return new Rational(lhs.numer * rhs.numer, lhs.denom * rhs.denom);
};

/**
 * @param {Rational}
 * @param {Rational}
 * @returns {Rational}
 */
Rational.div = function (lhs, rhs) {
  return new Rational(lhs.numer * rhs.denom, lhs.denom * rhs.numer);
};

/**
 * @param {Rational}
 * @param {Rational}
 * @returns {Rational}
 */
Rational.add = function (lhs, rhs) {
  return new Rational(
      lhs.numer * rhs.denom + lhs.denom * rhs.numer,
      lhs.denom * rhs.denom);
};

/**
 * @param {Rational}
 * @param {Rational}
 * @returns {Rational}
 */
Rational.sub = function (lhs, rhs) {

  var numer = lhs.numer * rhs.denom - lhs.denom * rhs.numer;
  if (numer < 0) throw RangeError('Rational.sub result is negative');

  return new Rational(numer, lhs.denom * rhs.denom);
};

/**
 * @param {Rational}
 * @param {Rational}
 * @returns {number}
 */
Rational.cmp = function (lhs, rhs) {
  return lhs.numer * rhs.denom - rhs.numer * lhs.denom;
};

/**
 * @param {Rational}
 * @param {Rational}
 * @returns {number}
 */
Rational.distance = function (lhs, rhs) {
  return Math.abs(lhs.toNumber() - rhs.toNumber());
};

/**
 * Euler's Gradus Suavitatis for a positive integer n: 1 + sum e_i * (p_i - 1).
 * @param {number}
 * @returns {number}
 */
var gradusSuavitatis = function (n) {
  var sum = 1;
  var d = 2;
  while (d * d <= n) {
    while (n % d === 0) {
      sum += d - 1;
      n /= d;
    }
    d += (d === 2 ? 1 : 2);
  }
  if (n > 1) {
    sum += n - 1;
  }
  return sum;
};

/**
 * Strip all factors of 2 from a positive integer.
 * @param {number}
 * @returns {number}
 */
var oddPart = function (n) {
  while ((n & 1) === 0) {
    n /= 2;
  }
  return n;
};

/**
 * Dissonance metrics between two Rational pitches (all symmetric in lhs, rhs).
 * Scales are calibrated so the mean-field Gibbs equilibrium effective key
 * count Neff = exp(H(p*)) matches the original Euclidean metric (~22 keys).
 */
Rational.metrics = {
  euclidean: function (lhs, rhs) {
    return Rational.div(lhs, rhs).norm();
  },
  tenney: function (lhs, rhs) {
    var q = Rational.div(lhs, rhs);
    return 4.30 * Math.log2(q.numer * q.denom);
  },
  euler: function (lhs, rhs) {
    var q = Rational.div(lhs, rhs);
    return 3.00 * gradusSuavitatis(q.numer * q.denom);
  },
  octave: function (lhs, rhs) {
    var q = Rational.div(lhs, rhs);
    var po = oddPart(q.numer);
    var qo = oddPart(q.denom);
    return 4.90 * Math.log2(po * qo) + 1.45 * Math.abs(Math.log2(q.numer / q.denom));
  }
};

/**
 * @param {Rational}
 * @param {Rational}
 * @returns {number}
 */
Rational.dissonance = function (lhs, rhs) {
  return Rational.metrics.euclidean(lhs, rhs);
};

test('Rational.metrics', function () {
  var r1 = new Rational(1, 1);
  var r54 = new Rational(5, 4);
  var r74 = new Rational(7, 4);
  var r98 = new Rational(9, 8);
  var r21 = new Rational(2, 1);

  for (var name in Rational.metrics) {
    var fn = Rational.metrics[name];
    var d12 = fn(r54, r74);
    var d21 = fn(r74, r54);
    assert(Math.abs(d12 - d21) < 1e-12, 'metric ' + name + ' is not symmetric');
    assert(fn(r1, r1) <= fn(r1, r21), 'metric ' + name + ' unison not minimal');
    assert(fn(r1, r21) < fn(r1, r98), 'metric ' + name + ' octave > major second');
  }
  // Under Euler's Gradus Suavitatis, 5-limit 9/8 is more consonant than 7-limit 7/4
  assert(Rational.metrics.euler(r1, r98) < Rational.metrics.euler(r1, r74),
      'euler should prefer 9/8 over 7/4');
  // Under Euclidean norm, 7/4 is more consonant than 9/8
  assert(Rational.metrics.euclidean(r1, r74) < Rational.metrics.euclidean(r1, r98),
      'euclidean should prefer 7/4 over 9/8');
});

/**
 * @param {number}
 * @returns {Rational[]}
 */
Rational.ball = function (radius) {
  var result = [];
  for (var i = 1; i <= radius; ++i) {
    for (var j = 1; j*j + i*i <= radius*radius; ++j) {
      if (gcd(i,j) === 1) {
        result.push(new Rational(i,j));
      }
    }
  }
  result.sort(Rational.cmp);
  return result;
};

test('Rational.ball', function(){
  var actual = Rational.ball(4).map(function(q){ return q.toNumber(); });
  var expected = [1/3, 1/2, 2/3, 1/1, 3/2, 2/1, 3/1];
  assertEqual(actual, expected);
});

test('Rational.ball of size 88', function(){
  var target = 191; // needs to be odd; 88 is even
  var f = function (r) { return Rational.ball(r).length; }

  var r0, r1;
  for (r0 = 3; f(r0) >= target; --r0) {}
  for (r1 = 3; f(r1) <= target; ++r1) {}

  var r;
  while (r0 < r1) {
    var r = (r0 + r1) / 2;
    var n = f(r);
    if (r0 === r1) break;
    if (n === target) break;
    if (n < target) r0 = r;
    else r1 = r;
  }

  if (f(Math.round(r)) === target) r = Math.round(r);
  log('Rational.ball(' + r + ').length = ' + target);
});

