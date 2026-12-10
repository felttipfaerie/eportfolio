// SPDX-License-Identifier: GPL-2.0-or-later
"use strict";

// CoreNLP's English PCFG runs locally in the browser through CheerpJ.
window.stanfordConstituency = (() => {
  const runtimeUrl = "https://cjrtnc.leaningtech.com/5.0/loader.js";
  const jarUrl = new URL("corenlp-parser-4.6.0.jar", document.currentScript.src);
  const available = /^https?:$/.test(location.protocol) && typeof WebAssembly === "object";
  const parentheses = {"(": "-LRB-", ")": "-RRB-", "[": "-LSB-", "]": "-RSB-", "{": "-LCB-", "}": "-RCB-"};
  const phraseLabels = {
    SBARQ: "SQ", SINV: "S", NAC: "NP", NML: "NP", NX: "NP",
    WHNP: "NP", WHPP: "PP", WHADVP: "ADVP", WHADJP: "ADJP", RRC: "SBAR", LST: "FRAG"
  };
  const wordLabels = {
    CC: "CONJ", CD: "NUM", DT: "DET", EX: "PRON", FW: "N", JJ: "ADJ", JJR: "ADJ", JJS: "ADJ",
    LS: "NUM", MD: "AUX", NN: "N", NNS: "N", NNP: "PROPN", NNPS: "PROPN", PDT: "DET",
    POS: "POSS", PRP: "PRON", "PRP$": "DET", RB: "ADV", RBR: "ADV", RBS: "ADV",
    RP: "PART", UH: "INTJ", SYM: "PUNCT", AFX: "ADJ", ADD: "N", NFP: "PUNCT", HYPH: "PUNCT"
  };
  const auxiliaries = new Set("am is are was were be been being have has had do does did".split(" "));
  let parserPromise;

  function loadParser() {
    if (!parserPromise) {
      parserPromise = (async () => {
        await new Promise((resolve, reject) => {
          const script = document.createElement("script");
          script.src = runtimeUrl;
          script.onload = resolve;
          script.onerror = reject;
          document.head.append(script);
        });
        await window.cheerpjInit({version: 21, status: "none"});
        const library = await window.cheerpjRunLibrary("/app" + jarUrl.pathname);
        const Parser = await library.edu.stanford.nlp.parser.lexparser.LexicalizedParser;
        const parser = await Parser.loadModel();
        return {
          parser,
          ArrayList: await library.java.util.ArrayList,
          Word: await library.edu.stanford.nlp.ling.Word
        };
      })();
    }
    return parserPromise;
  }

  function readTree(source) {
    const parts = source.match(/\(|\)|[^\s()]+/g) || [];
    let position = 0;
    function readBranch() {
      if (parts[position++] !== "(") throw new Error("Missing opening bracket in Stanford parse.");
      const tag = parts[position++];
      const children = [];
      if (parts[position] !== "(") {
        const word = parts[position++];
        if (typeof word !== "string" || word === ")" || parts[position++] !== ")") {
          throw new Error("Invalid terminal in Stanford parse.");
        }
        return {tag, word};
      }
      while (parts[position] === "(") children.push(readBranch());
      if (parts[position++] !== ")") throw new Error("Missing closing bracket in Stanford parse.");
      return {tag, children};
    }
    const root = readBranch();
    if (position !== parts.length) throw new Error("Unexpected text after Stanford parse.");
    return root;
  }

  function convertTree(source, tokens, supportedLabels) {
    let root = readTree(source);
    if (root.tag === "ROOT" && root.children?.length === 1) root = root.children[0];
    if (!root.children || root.tag === "X") return null;

    let index = 0;
    function convert(node, parent, relative = false) {
      const tag = node.tag;
      if (node.word !== undefined) {
        const word = tokens[index];
        if (node.word !== word && node.word !== parentheses[word]) {
          throw new Error("Stanford parse terminals do not match the sentence tiles.");
        }
        let label = wordLabels[tag];
        if (tag.startsWith("W")) label = relative ? "REL" : "WH";
        else if (tag === "IN") label = parent?.tag === "SBAR" ? "SUB" : "P";
        else if (tag === "TO") label = parent?.tag === "PP" ? "P" : "AUX";
        else if (tag.startsWith("VB")) {
          const auxiliaryPosition = parent?.children.some(sibling => sibling.tag === "VP");
          label = auxiliaryPosition && auxiliaries.has(word.toLowerCase()) ? "AUX" : "V";
        } else if (!label && /^[^\p{L}\p{N}]+$/u.test(word)) label = "PUNCT";
        return {label: label || "X", children: [{index: index++}]};
      }

      const isRelative = tag === "SBAR" ? ["NP", "NML", "NX"].includes(parent?.tag) : relative;
      const children = node.children.map(child => convert(child, node, isRelative));
      const label = phraseLabels[tag] || tag;
      if (tag.startsWith("WH") && children.length === 1 && ["REL", "WH"].includes(children[0].label)) {
        return children[0];
      }
      if (tag === "INTJ" && children.length === 1 && children[0].label === "INTJ") return children[0];
      return {label: supportedLabels.has(label) ? label : "X", children};
    }

    const tree = convert(root, null);
    if (index !== tokens.length) return null;
    if (["S", "SQ", "FRAG"].includes(tree.label)) return tree;
    const leading = [];
    const trailing = [];
    while (tree.children[0]?.label === "PUNCT") leading.push(tree.children.shift());
    while (tree.children.at(-1)?.label === "PUNCT") trailing.unshift(tree.children.pop());
    return tree.children.length ? {label: "FRAG", children: [...leading, tree, ...trailing]} : null;
  }

  async function parse(tokens, supportedLabels, stillCurrent) {
    const {parser, ArrayList, Word} = await loadParser();
    if (!stillCurrent()) return null;
    const list = await new ArrayList();
    for (const word of tokens) await list.add(await new Word(parentheses[word] || word));
    const tree = await parser.parse(list);
    return tree ? convertTree(await tree.toString(), tokens, supportedLabels) : null;
  }

  return {available, parse};
})();
