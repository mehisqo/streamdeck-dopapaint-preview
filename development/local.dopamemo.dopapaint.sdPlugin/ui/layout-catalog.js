"use strict";
var DopaLayoutCatalog = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // src/catalog.mjs
  var catalog_exports = {};
  __export(catalog_exports, {
    builtinNames: () => builtinNames,
    builtinOptions: () => builtinOptions,
    selectionModes: () => selectionModes
  });

  // src/paint-tools.mjs
  var selectionModes = [
    { value: "all", label: "\u9078\u629E\u30C4\u30FC\u30EB\u5168\u4F53\uFF08\u524D\u56DE\u306E\u7A2E\u985E\uFF09" },
    { value: "lasso", label: "\u6295\u3052\u7E04" },
    { value: "rect", label: "\u77E9\u5F62" },
    { value: "oval", label: "\u5186\u5F62" },
    { value: "wand", label: "\u81EA\u52D5\u9078\u629E", quick: "wand" },
    { value: "range", label: "\u8272\u57DF\u9078\u629E", quick: "range" },
    { value: "brush", label: "\u9078\u629E\u30D6\u30E9\u30B7" },
    { value: "part", label: "UV\u5CF6\u9078\u629E", quick: "island" },
    { value: "face", label: "\u30DD\u30EA\u30B4\u30F3\u9078\u629E", quick: "polygon" },
    { value: "weight", label: "\u30A6\u30A7\u30A4\u30C8\u9078\u629E" },
    { value: "vector", label: "\u30D9\u30AF\u30BF\u30FC\u9078\u629E", quick: "vecsel" }
  ];

  // src/catalog.mjs
  var builtinNames = [
    "3D paint",
    "2D paint",
    "2D multi",
    "UV edit",
    "Brush studio",
    "3D modeling",
    "3D focus",
    "3D check",
    "Vector timeline"
  ];
  var labels = {
    "3D paint": "3D\u30DA\u30A4\u30F3\u30C8",
    "2D paint": "2D\u30DA\u30A4\u30F3\u30C8",
    "2D multi": "2D\u30DE\u30EB\u30C1",
    "UV edit": "UV\u7DE8\u96C6",
    "Brush studio": "\u30D6\u30E9\u30B7\u30B9\u30BF\u30B8\u30AA",
    "3D modeling": "3D\u30E2\u30C7\u30EA\u30F3\u30B0",
    "3D focus": "3D\u30D5\u30A9\u30FC\u30AB\u30B9",
    "3D check": "3D\u30C1\u30A7\u30C3\u30AF",
    "Vector timeline": "\u30D9\u30AF\u30BF\u30FC\u30BF\u30A4\u30E0\u30E9\u30A4\u30F3"
  };
  function builtinOptions(rows = builtinNames.map((name) => ({ name, builtin: true }))) {
    if (!Array.isArray(rows)) throw new Error("\u30EC\u30A4\u30A2\u30A6\u30C8\u4E00\u89A7\u3092\u8AAD\u307F\u53D6\u308C\u307E\u305B\u3093\u3067\u3057\u305F\u3002");
    const seen = /* @__PURE__ */ new Set();
    return rows.filter((row) => row?.builtin === true && typeof row.name === "string" && row.name && !seen.has(row.name) && seen.add(row.name)).map((row) => ({
      name: row.name,
      label: labels[row.name] ? `${labels[row.name]}\uFF08${row.name}\uFF09` : row.name
    }));
  }
  return __toCommonJS(catalog_exports);
})();
