if (!Array.prototype.includes) {
  Object.defineProperty(Array.prototype, "includes", {
    value: function(valueToFind, fromIndex) {
      if (this == null) {
        throw new TypeError('"this" is null or not defined');
      }
      var o = Object(this);
      var len = o.length >>> 0;
      if (len === 0) {
        return false;
      }
      var n = fromIndex | 0;
      var k = Math.max(n >= 0 ? n : len - Math.abs(n), 0);
      function sameValueZero(x, y) {
        return (
          x === y ||
          (typeof x === "number" &&
            typeof y === "number" &&
            isNaN(x) &&
            isNaN(y))
        );
      }
      while (k < len) {
        if (sameValueZero(o[k], valueToFind)) {
          return true;
        }
        k++;
      }
      return false;
    }
  });
}
if (!Array.from) {
  Array.from = (function() {
    var symbolIterator;
    try {
      symbolIterator = Symbol.iterator
        ? Symbol.iterator
        : "Symbol(Symbol.iterator)";
    } catch (e) {
      symbolIterator = "Symbol(Symbol.iterator)";
    }
    var toStr = Object.prototype.toString;
    var isCallable = function(fn) {
      return typeof fn === "function" || toStr.call(fn) === "[object Function]";
    };
    var toInteger = function(value) {
      var number = Number(value);
      if (isNaN(number)) {
        return 0;
      }
      if (number === 0 || !isFinite(number)) {
        return number;
      }
      return (number > 0 ? 1 : -1) * Math.floor(Math.abs(number));
    };
    var maxSafeInteger = Math.pow(2, 53) - 1;
    var toLength = function(value) {
      var len = toInteger(value);
      return Math.min(Math.max(len, 0), maxSafeInteger);
    };
    var setGetItemHandler = function setGetItemHandler(isIterator, items) {
      var iterator = isIterator && items[symbolIterator]();
      return function getItem(k) {
        return isIterator ? iterator.next() : items[k];
      };
    };
    var getArray = function getArray(T, A, len, getItem, isIterator, mapFn) {
      var k = 0;
      while (k < len || isIterator) {
        var item = getItem(k);
        var kValue = isIterator ? item.value : item;
        if (isIterator && item.done) {
          return A;
        } else {
          if (mapFn) {
            A[k] =
              typeof T === "undefined"
                ? mapFn(kValue, k)
                : mapFn.call(T, kValue, k);
          } else {
            A[k] = kValue;
          }
        }
        k += 1;
      }
      if (isIterator) {
        throw new TypeError(
          "Array.from: provided arrayLike or iterator has length more then 2 ** 52 - 1"
        );
      } else {
        A.length = len;
      }
      return A;
    };
    return function from(arrayLikeOrIterator) {
      var C = this;
      var items = Object(arrayLikeOrIterator);
      var isIterator = isCallable(items[symbolIterator]);
      if (arrayLikeOrIterator == null && !isIterator) {
        throw new TypeError(
          "Array.from requires an array-like object or iterator - not null or undefined"
        );
      }
      var mapFn = arguments.length > 1 ? arguments[1] : void undefined;
      var T;
      if (typeof mapFn !== "undefined") {
        if (!isCallable(mapFn)) {
          throw new TypeError(
            "Array.from: when provided, the second argument must be a function"
          );
        }
        if (arguments.length > 2) {
          T = arguments[2];
        }
      }
      var len = toLength(items.length);
      var A = isCallable(C) ? Object(new C(len)) : new Array(len);
      return getArray(
        T,
        A,
        len,
        setGetItemHandler(isIterator, items),
        isIterator,
        mapFn
      );
    };
  })();
}
if (
  typeof Map == "undefined" ||
  !Map.prototype.keys ||
  typeof Set == "undefined" ||
  !Set.prototype.keys
) {
  (function() {
    var keycur,
      i,
      len,
      k,
      v,
      iterable,
      Mapproto = {
        delete: function(key) {
          keycur = NaNsearch(this.k, key);
          if (!~keycur) {
            return false;
          }
          this.k.splice(keycur, 1);
          this.v.splice(keycur, 1);
          --this.size;
          return true;
        },
        get: function(key) {
          return this.v[NaNsearch(this.k, key)];
        },
        set: function(key, value) {
          keycur = NaNsearch(this.k, key);
          if (!~keycur) {
            this.k[(keycur = this.size++)] = key;
          }
          this.v[keycur] = value;
          return this;
        },
        has: function(key) {
          return NaNsearch(this.k, key) > -1;
        },
        clear: function() {
          this.k.length = this.v.length = this.size = 0;
        },
        forEach: function(Func, thisArg) {
          if (thisArg) {
            Func = Func.bind(thisArg);
          }
          var i = -1,
            len = this.size;
          while (++i !== len) {
            Func(this.v[i], this.k[i], this);
          }
        },
        entries: function() {
          var nextIndex = 0,
            that = this;
          return {
            next: function() {
              return nextIndex !== that.size
                ? {
                    value: [that.k[nextIndex++], that.v[nextIndex]],
                    done: false
                  }
                : { done: true };
            }
          };
        },
        keys: function() {
          var nextIndex = 0,
            that = this;
          return {
            next: function() {
              return nextIndex !== that.size
                ? { value: that.k[nextIndex++], done: false }
                : { done: true };
            }
          };
        },
        values: function() {
          var nextIndex = 0,
            that = this;
          return {
            next: function() {
              return nextIndex !== that.size
                ? { value: that.v[nextIndex++], done: false }
                : { done: true };
            }
          };
        },
        toString: function() {
          return "[object Map]";
        }
      };
    function NaNsearch(arr, val) {
      if (val === val) {
        return arr.indexOf(val);
      }
      (i = 0), (len = arr.length);
      while (arr[i] === arr[i] && ++i !== len) {}
      return i;
    }
    WeakMap = Map = function(raw) {
      k = this.k = [];
      v = this.v = [];
      len = 0;
      if (raw !== undefined && raw !== null) {
        iterable = Object(raw);
        i = +iterable.length;
        if (i != i) {
          throw new TypeError(
            "(" + (raw.toString || iterable.toString)() + ") is not iterable"
          );
        }
        while (i--) {
          if (iterable[i] instanceof Object) {
            if (!~NaNsearch(k, iterable[i][0])) {
              (k[len] = iterable[i][0]), (v[len++] = iterable[i][1]);
            }
          } else {
            throw new TypeError(
              "Iterator value " + iterable[i] + " is not an entry object"
            );
          }
        }
        k.reverse();
        v.reverse();
      }
      this.size = len;
    };
    Map.prototype = Mapproto;
    WeakSet = Set = function(raw) {
      k = this.k = this.v = [];
      len = 0;
      if (raw !== undefined && raw !== null) {
        iterable = Object(raw);
        i = +iterable.length;
        if (i != i) {
          throw new TypeError(
            "(" + (raw.toString || iterable.toString)() + ") is not iterable"
          );
        }
        while (i--) {
          if (!~NaNsearch(k, iterable[i])) {
            k[len++] = iterable[i];
          }
        }
        k.reverse();
      }
      this.size = len;
    };
    Set.prototype = {
      delete: function(value) {
        keycur = NaNsearch(this.k, value);
        if (!~keycur) {
          return false;
        }
        this.k.splice(keycur, 1);
        --this.size;
        return true;
      },
      add: function(value) {
        keycur = NaNsearch(this.k, value);
        if (!~keycur) {
          keycur = this.size++;
        }
        this.k[keycur] = value;
        return this;
      },
      has: Mapproto.has,
      clear: Mapproto.clear,
      forEach: Mapproto.forEach,
      entries: Mapproto.entries,
      keys: Mapproto.keys,
      values: Mapproto.keys,
      toString: function() {
        return "[object Set]";
      }
    };
  })();
}
if (!Object.values) {
  Object.values = function(obj) {
    if (obj !== Object(obj)) {
      throw new TypeError("Object.values called on a non-object");
    }
    var val = [];
    var key;
    for (key in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        val.push(obj[key]);
      }
    }
    return val;
  };
}
