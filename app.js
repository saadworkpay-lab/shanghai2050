import {createRouteMap} from "./route-map.mjs";

(function () {
  "use strict";

  var data = window.SHANGHAI_DATA;
  var byId = function (id) { return document.getElementById(id); };
  var sceneById = {};
  data.scenes.forEach(function (scene) { sceneById[scene.id] = scene; });
  var views = ["start", "map", "player", "card"];
  var endingPhases = ["common", "ending", "card"];
  var video = byId("film-video");
  var still = byId("film-still");
  var playerStatus = byId("player-status");
  var choicePanel = byId("choice-panel");
  var choiceSeconds = byId("choice-seconds");
  var timerFill = byId("timer-fill");
  var storeKey = "liubian2050-h5-v1";
  var memory = restore();
  var round = memory.current;
  var view = "start";
  var timer = null;
  var activeClip = null;
  var mapAudioContext = null;
  var mapAudioBuffer = null;
  var mapAudioSource = null;
  var undoStack = [];
  var selectedPlace = null;
  var moving = false;
  var returnFocus = null;
  var map = null;

  function restore() {
    var empty = {count: 0, hidden: [], current: null, history: {}, collection: {}};
    try {
      var remembered = JSON.parse(localStorage.getItem(storeKey));
      if (!remembered) return empty;
      if (!Number.isInteger(remembered.count) || remembered.count < 0) return empty;
      var candidate = remembered.current;
      if (candidate && (!Array.isArray(candidate.route) || !candidate.route.every(function (id) { return sceneById[id]; })
        || new Set(candidate.route).size !== candidate.route.length
        || candidate.route.length > 14 || !candidate.picks || !candidate.results || !Array.isArray(candidate.gold)
        || !["opening", "order", "hook", "choice", "timeout", "branch", "stamp", "common", "ending", "card"].includes(candidate.phase)
        || (candidate.locked && ((!endingPhases.includes(candidate.phase) && candidate.route.length !== 14)
          || !Number.isInteger(candidate.index) || candidate.index < 0 || candidate.index >= Math.max(1, candidate.route.length))))) {
        remembered.current = null;
      } else if (candidate && candidate.phase === "order" && !candidate.openingComplete) {
        // Preserve the route draft from versions that played the opening after sorting.
        candidate.phase = "opening";
        candidate.time = 0;
        candidate.left = null;
      }
      return Object.assign(empty, remembered);
    } catch (error) { return empty; }
  }

  function save() {
    memory.current = round;
    try { localStorage.setItem(storeKey, JSON.stringify(memory)); } catch (error) { /* In-memory play continues. */ }
  }

  function prepareRouteMap() {
    if (!map) map = createRouteMap(data, onMarker);
    return map;
  }

  function newRound() {
    prepareMapAudio();
    cancelTimer();
    clearClip();
    round = {
      id: Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8),
      route: [], index: 0, phase: "opening", openingComplete: false,
      locked: false, picks: {}, results: {}, gold: [], time: 0, left: null,
      variant: null, cardCount: null
    };
    undoStack = [];
    selectedPlace = null;
    moving = false;
    returnFocus = null;
    prepareRouteMap().reset();
    save();
    showPlayer();
  }

  function reveal(name) {
    view = name;
    if (name !== "map") stopMapAudio();
    byId("app").dataset.view = name;
    views.forEach(function (item) { byId(item + "-view").hidden = item !== name; });
    if (name === "map") startMapAudio();
  }

  function prepareMapAudio() {
    if (!mapAudioContext) {
      var AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) return null;
      try { mapAudioContext = new AudioContext(); } catch (error) { return null; }
    }
    if (mapAudioContext.state !== "running") {
      mapAudioContext.resume().catch(function () { /* Retry on the next map entry. */ });
    }
    if (!mapAudioBuffer) {
      mapAudioBuffer = fetch("./assets/map-audio.mp3").then(function (response) {
        if (!response.ok) throw new Error("Map audio unavailable");
        return response.arrayBuffer();
      }).then(function (bytes) {
        return new Promise(function (resolve, reject) {
          mapAudioContext.decodeAudioData(bytes, resolve, reject);
        });
      }).catch(function () {
        mapAudioBuffer = null;
        return null;
      });
    }
    return mapAudioBuffer;
  }

  function startMapAudio() {
    if (document.hidden) return;
    var loaded = prepareMapAudio();
    if (!loaded) return;
    loaded.then(function (buffer) {
      if (!buffer || view !== "map" || document.hidden || mapAudioSource) return;
      var source = mapAudioContext.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      source.connect(mapAudioContext.destination);
      source.start();
      mapAudioSource = source;
    });
  }

  function stopMapAudio() {
    if (!mapAudioSource) return;
    mapAudioSource.stop();
    mapAudioSource.disconnect();
    mapAudioSource = null;
  }

  function atScene() { return sceneById[round.route[round.index]]; }
  function atBranch() { var scene = atScene(); return scene && scene.branches[round.picks[scene.id].side]; }
  function phaseIsOneOf(values) { return values.indexOf(round.phase) >= 0; }
  function isVideoPhase() { return phaseIsOneOf(["opening", "hook", "branch", "common", "ending"]); }

  function updateMap(message) {
    var route = round.route;
    var current = round.locked && !phaseIsOneOf(endingPhases) ? route[round.index] : null;
    var summary = "";
    if (round.locked) {
      summary = round.phase === "card" ? "本轮路线 · 自由查看" : "路线已锁定。查看地点，或继续播放。";
      if (selectedPlace) {
        var place = sceneById[selectedPlace];
        var order = route.indexOf(selectedPlace) + 1;
        var status = round.results[selectedPlace] ? "已完成" : selectedPlace === current ? "当前站" : "待前往";
        summary = order ? "第 " + order + " 站 · " + place.place + " · " + status : place.place + " · 未入列";
      }
    } else if (moving) {
      summary = "点一个已入列的地点，把「" + sceneById[selectedPlace].place + "」移到它前面。";
    } else if (selectedPlace) {
      summary = "第 " + (route.indexOf(selectedPlace) + 1) + " 站 · " + sceneById[selectedPlace].place;
      if (route.length === 14) summary += " · 路线已排好";
    } else {
      summary = "依次点选地图图标，排满 14 站后开始播放。";
    }
    byId("map-message").textContent = message || summary;
    byId("map-title").textContent = round.locked ? "路线地图" : "规划路线";
    byId("map-count").textContent = ("0" + route.length).slice(-2);
    byId("map-edit-actions").hidden = round.locked || moving;
    byId("map-inspect-actions").hidden = !round.locked;
    byId("continue").hidden = round.phase === "card";
    byId("back-card").hidden = round.phase !== "card";
    byId("move-actions").hidden = !selectedPlace || round.locked;
    byId("move-before").hidden = moving;
    byId("move-end").hidden = moving;
    byId("undo").disabled = !undoStack.length;
    byId("clear").disabled = !route.length;
    byId("confirm").disabled = route.length !== 14;
    prepareRouteMap().update({
      route: route, finished: round.results, focus: selectedPlace,
      current: current
    });
  }

  function showMap() {
    reveal("map");
    updateMap();
  }

  function editRoute(next) {
    if (round.locked) return;
    undoStack.push(round.route.slice());
    round.route = next;
    save();
    updateMap();
  }

  function onMarker(id) {
    if (view !== "map" || !round) return;
    if (round.locked) {
      selectedPlace = id;
      updateMap();
      return;
    }
    var route = round.route.slice();
    if (moving) {
      if (route.indexOf(id) < 0) {
        updateMap("请选择一个已入列的地点。");
        return;
      }
      moving = false;
      if (selectedPlace === id) { updateMap(); return; }
      route.splice(route.indexOf(selectedPlace), 1);
      route.splice(route.indexOf(id), 0, selectedPlace);
      editRoute(route);
    } else if (route.indexOf(id) < 0) {
      selectedPlace = id;
      route.push(id);
      editRoute(route);
    } else {
      selectedPlace = id;
      updateMap();
    }
  }

  function cancelTimer() {
    if (!timer) return;
    clearTimeout(timer.task);
    cancelAnimationFrame(timer.frame);
    timer = null;
  }

  function pauseTimer() {
    if (!timer) return;
    round.left = Math.max(0, timer.deadline - performance.now());
    cancelTimer();
  }

  function choiceTick() {
    if (!timer || round.phase !== "choice") return;
    var left = Math.max(0, timer.deadline - performance.now());
    choiceSeconds.textContent = Math.ceil(left / 1000) + " 秒";
    timerFill.style.transform = "scaleX(" + (left / 15000) + ")";
    byId("choice-panel").querySelector(".countdown").classList.toggle("is-short", left <= 5000);
    timer.frame = requestAnimationFrame(choiceTick);
  }

  function waitForPhase(callback) {
    if (timer || document.hidden || view !== "player") return;
    var phase = round.phase;
    var length = Math.max(0, round.left);
    timer = {deadline: performance.now() + length};
    timer.task = setTimeout(function () {
      cancelTimer();
      if (round.phase === phase && view === "player") callback();
    }, length);
    if (phase === "choice") choiceTick();
  }

  function commit(side, timeout) {
    if (view !== "player" || round.phase !== "choice") return;
    if (!timeout && timer && performance.now() >= timer.deadline) {
      commit(null, true);
      return;
    }
    var scene = atScene();
    if (round.picks[scene.id]) return;
    cancelTimer();
    var roll = timeout ? Math.random() : null;
    round.picks[scene.id] = {side: timeout ? (roll < 0.5 ? "A" : "B") : side, timeout: timeout, roll: roll};
    if (timeout) {
      memory.count += 1;
      if (memory.count <= 3) memory.hidden.push("H0" + memory.count);
    }
    enter(timeout ? "timeout" : "branch", timeout ? 400 : null);
  }

  function clearClip() {
    activeClip = null;
    video.pause();
    video.removeAttribute("src");
    video.load();
    byId("film-retry").hidden = true;
  }

  function clipForPhase() {
    if (round.phase === "opening") return "intro.mp4";
    if (round.phase === "hook") return atScene().hook;
    if (round.phase === "branch") return atBranch().clip;
    if (round.phase === "common") return "ending-common.mp4";
    return round.variant === "hidden" ? "ending-hidden.mp4" : "ending-standard.mp4";
  }

  function showRetry(message, label) {
    byId("film-error").textContent = message;
    byId("retry-video").textContent = label;
    byId("film-retry").hidden = false;
  }

  function playActive() {
    var playing = activeClip;
    if (!playing || view !== "player" || document.hidden) return;
    byId("film-retry").hidden = true;
    var requested = video.play();
    if (requested) requested.catch(function (error) {
      if (activeClip !== playing || view !== "player" || document.hidden || error.name === "AbortError" || video.error) return;
      showRetry("点击继续播放影片。", "播放视频");
    });
  }

  function playerStart() {
    var file = clipForPhase();
    if (!activeClip || activeClip.phase !== round.phase || activeClip.file !== file) {
      var resume = round.time;
      clearClip();
      activeClip = {phase: round.phase, file: file, startAt: resume, ready: false};
      video.src = "./assets/video/" + file;
    }
    playActive();
  }

  function pauseVideo() {
    if (!activeClip || !isVideoPhase()) return;
    if (activeClip.ready) round.time = video.currentTime;
    video.pause();
  }

  function displayStill(scene) {
    var url = "./assets/posters/" + (scene ? scene.node : "opening") + ".jpg";
    if (still.getAttribute("src") !== url) still.src = url;
    still.hidden = false;
    video.hidden = true;
  }

  function showStamp() {
    var branch = atBranch();
    var hasFrame = activeClip && activeClip.file === branch.clip && video.ended && !video.error;
    if (hasFrame) { still.hidden = true; video.hidden = false; }
    else displayStill(atScene());
    var overlay = byId("stamp-overlay");
    overlay.style.setProperty("--stamp-color", branch.color);
    byId("stamp-code").textContent = branch.id;
    byId("stamp-title").textContent = branch.achievement;
    byId("stamp-tagline").textContent = branch.tagline;
    overlay.hidden = false;
    waitForPhase(afterStamp);
  }

  function showPlayer() {
    reveal("player");
    var scene = atScene();
    var placeStage = phaseIsOneOf(["hook", "choice", "timeout", "branch", "stamp"]);
    byId("player-stage").textContent = placeStage ? "第 " + (round.index + 1) + " / 14 站" : "流变 2050";
    byId("player-place").textContent = placeStage ? scene.place : round.phase === "opening" ? "开场" : "结尾";
    byId("player-map").hidden = !round.locked;
    byId("stamp-overlay").hidden = true;
    byId("film-retry").hidden = true;
    choicePanel.hidden = round.phase !== "choice";
    playerStatus.textContent = "";

    if (isVideoPhase()) {
      still.hidden = true;
      video.hidden = false;
      video.poster = "./assets/posters/" + (placeStage ? scene.node : "opening") + ".jpg";
      playerStart();
    } else if (round.phase === "choice") {
      displayStill(scene);
      byId("choice-question").textContent = scene.question;
      byId("choice-a").querySelector("span").textContent = scene.branches.A.option;
      byId("choice-b").querySelector("span").textContent = scene.branches.B.option;
      waitForPhase(function () { commit(null, true); });
    } else if (round.phase === "timeout") {
      displayStill(scene);
      playerStatus.textContent = "超时 · 随机选择 " + round.picks[scene.id].side;
      waitForPhase(function () { enter("branch"); });
    } else if (round.phase === "stamp") {
      showStamp();
    }
  }

  function enter(phase, left, showRoute) {
    cancelTimer();
    round.phase = phase;
    round.left = left == null ? null : left;
    round.time = 0;
    save();
    if (phase === "order" || showRoute) {
      clearClip();
      showMap();
    } else if (phase === "card") {
      clearClip();
      showCard();
    } else {
      showPlayer();
    }
  }

  function finishBranch() {
    var scene = atScene();
    var side = round.picks[scene.id].side;
    var branch = scene.branches[side];
    round.results[scene.id] = side;
    memory.collection[branch.id] = true;
    if (branch.gold && round.gold.indexOf(branch.gold) < 0) {
      round.gold.push(branch.gold);
      memory.collection["G0" + branch.gold] = true;
    }
    enter("stamp", 1200);
  }

  function finishOpening(showRoute) {
    round.openingComplete = true;
    enter(round.locked ? "hook" : "order", null, showRoute);
  }

  function startEnding() {
    round.locked = true;
    round.variant = memory.count >= 3 ? "hidden" : "standard";
    selectedPlace = null;
    moving = false;
    enter("common");
  }

  function afterStamp() {
    if (round.index < round.route.length - 1) {
      round.index += 1;
      enter("hook");
    } else {
      startEnding();
    }
  }

  function endClip() {
    if (!activeClip || activeClip.phase !== round.phase || view !== "player") return;
    switch (round.phase) {
      case "opening": finishOpening(); break;
      case "hook": enter("choice", 15000); break;
      case "branch": finishBranch(); break;
      case "common": enter("ending"); break;
      case "ending":
        round.cardCount = memory.count;
        memory.history[round.id] = {
          date: Date.now(), route: round.route.slice(), results: Object.assign({}, round.results),
          gold: round.gold.slice(), count: round.cardCount, variant: round.variant
        };
        enter("card");
        break;
    }
  }

  function showCard() {
    reveal("card");
    byId("save-card").disabled = true;
    window.showShanghaiCard(data, round, round.cardCount)
      .then(function () { byId("save-card").disabled = false; });
    byId("save-card").focus();
  }

  function resume() {
    if (!round) return;
    if (round.phase === "order") showMap();
    else if (round.phase === "card") showCard();
    else {
      if (round.phase === "opening") {
        prepareMapAudio();
        prepareRouteMap();
      }
      showPlayer();
    }
  }

  video.addEventListener("ended", endClip);
  video.addEventListener("loadedmetadata", function () {
    if (!activeClip || activeClip.phase !== round.phase) return;
    activeClip.ready = true;
    if (activeClip.startAt > 0.05 && isFinite(video.duration)) {
      video.currentTime = Math.min(activeClip.startAt, Math.max(0, video.duration - 0.08));
    }
    activeClip.startAt = 0;
  });
  video.addEventListener("timeupdate", function () {
    if (!activeClip || !activeClip.ready || view !== "player" || !isVideoPhase()) return;
    if (Math.abs(video.currentTime - round.time) >= 0.9) {
      round.time = video.currentTime;
      save();
    }
  });
  video.addEventListener("error", function () {
    if (!activeClip || activeClip.phase !== round.phase || view !== "player") return;
    if (round.phase === "hook") enter("choice", 15000);
    else showRetry("视频加载失败，可以重新播放。", "重试");
  });
  video.addEventListener("playing", function () { byId("film-retry").hidden = true; });

  byId("begin").addEventListener("click", newRound);
  byId("restore").hidden = !round;
  byId("restore").addEventListener("click", resume);
  byId("confirm").addEventListener("click", function () {
    if (!round || round.phase !== "order" || round.locked || round.route.length !== 14) return;
    round.locked = true;
    selectedPlace = null;
    moving = false;
    enter("hook");
  });
  byId("undo").addEventListener("click", function () {
    if (!undoStack.length || round.locked) return;
    selectedPlace = null;
    moving = false;
    round.route = undoStack.pop();
    save();
    updateMap();
  });
  byId("clear").addEventListener("click", function () {
    selectedPlace = null;
    moving = false;
    editRoute([]);
  });
  byId("move-before").addEventListener("click", function () { moving = true; updateMap(); });
  byId("move-end").addEventListener("click", function () {
    var next = round.route.filter(function (id) { return id !== selectedPlace; });
    next.push(selectedPlace);
    moving = false;
    editRoute(next);
  });
  byId("cancel-move").addEventListener("click", function () { moving = false; selectedPlace = null; updateMap(); });
  byId("player-map").addEventListener("click", function () {
    pauseTimer();
    pauseVideo();
    save();
    selectedPlace = null;
    returnFocus = byId("player-map");
    showMap();
    byId("continue").focus();
  });
  byId("continue").addEventListener("click", function () {
    resume();
    if (returnFocus) returnFocus.focus();
    returnFocus = null;
  });
  byId("restart").addEventListener("click", newRound);
  byId("replay").addEventListener("click", newRound);
  byId("card-map").addEventListener("click", function () { selectedPlace = null; showMap(); });
  byId("back-card").addEventListener("click", showCard);
  byId("save-card").addEventListener("click", function () { window.openShanghaiCardPreview(); });
  byId("choice-a").addEventListener("click", function () { commit("A", false); });
  byId("choice-b").addEventListener("click", function () { commit("B", false); });
  byId("retry-video").addEventListener("click", function () {
    if (video.error) clearClip();
    playerStart();
  });
  document.addEventListener("keydown", function (event) {
    if (!round || event.repeat || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    var key = event.key.toUpperCase();
    if (key === "E" && view === "player" && round.phase === "opening") {
      finishOpening(true);
    } else if (key === "R" && (view === "map" || view === "player")
        && phaseIsOneOf(["order", "hook", "choice", "timeout", "branch", "stamp"])) {
      startEnding();
    } else if (view === "player" && round.phase === "choice" && (key === "A" || key === "B")) {
      commit(key, false);
    }
  });
  document.addEventListener("visibilitychange", function () {
    if (document.hidden && mapAudioContext) {
      mapAudioContext.suspend().catch(function () { /* The document may be closing. */ });
    } else if (!document.hidden && view === "map") {
      startMapAudio();
    }
    if (view !== "player" || !round) return;
    if (document.hidden) {
      pauseTimer();
      pauseVideo();
      save();
    } else {
      showPlayer();
    }
  });
}());
