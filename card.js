(function () {
  "use strict";

  var canvas = document.getElementById("card-canvas");
  var details = document.getElementById("card-details");
  var imageLoads = {};
  var hiddenTitle = "隐藏剧情";
  var previewUrl;

  function text(tag, literal, className) {
    var node = document.createElement(tag);
    node.textContent = literal;
    if (className) node.className = className;
    return node;
  }

  function block(title) {
    var card = document.createElement("section");
    card.className = "card-section";
    card.appendChild(text("h3", title));
    details.appendChild(card);
    return card;
  }

  function phaseLabel(count) {
    var stages = ["尚未解锁", "第一阶段", "第二阶段", "第三阶段"];
    return stages[Math.min(count, 3)];
  }

  function goldLabel(number) {
    return "【五星好市民】（" + number + "）";
  }

  function achievementFor(round, scene) {
    var side = round.results[scene.id];
    return side ? scene.branches[side] : null;
  }

  function buildDetails(data, round, count, endingStamp) {
    while (details.firstChild) details.removeChild(details.firstChild);
    var story = block("剧情成就");
    var grid = document.createElement("div");
    grid.className = "card-story-grid";
    data.scenes.forEach(function (scene) {
      var branch = achievementFor(round, scene);
      var item = document.createElement("div");
      item.className = "card-story-item";
      item.appendChild(text("span", scene.node, "card-number"));
      var content = document.createElement("div");
      content.appendChild(text("strong", scene.place));
      content.appendChild(text("p", branch ? branch.achievement : "未点亮", "card-story-achievement"));
      if (branch) {
        content.appendChild(text("p", branch.tagline, "card-story-tagline"));
        var stamp = text("span", branch.id, "card-story-stamp");
        stamp.style.color = branch.color;
        content.appendChild(stamp);
      }
      item.appendChild(content);
      grid.appendChild(item);
    });
    story.appendChild(grid);

    var gold = block("收集成就");
    var group = document.createElement("div");
    group.className = "gold-group" + (round.gold.length === 5 ? " is-complete" : "");
    for (var n = 1; n <= 5; n += 1) {
      var lit = round.gold.indexOf(n) >= 0;
      group.appendChild(text("p", goldLabel(n) + (lit ? " · 已点亮" : " · 未点亮"), lit ? "earned" : ""));
    }
    gold.appendChild(group);

    var hidden = block(hiddenTitle);
    hidden.classList.add("card-hidden");
    hidden.appendChild(text("p", "选择困难 ×" + count, "hidden-total"));
    hidden.appendChild(text("p", phaseLabel(count), "hidden-stage"));
    var badge = document.createElement("img");
    badge.className = "card-ending-stamp";
    badge.src = endingStamp.src;
    badge.alt = endingStamp.label;
    hidden.appendChild(badge);
  }

  function fitText(context, value, size, maxWidth, x, y, color, weight) {
    var family = '"Microsoft YaHei UI","PingFang SC",sans-serif';
    context.font = (weight || 500) + " " + size + "px " + family;
    while (context.measureText(value).width > maxWidth && size > 12) {
      size -= 1;
      context.font = (weight || 500) + " " + size + "px " + family;
    }
    context.fillStyle = color;
    context.fillText(value, x, y, maxWidth);
  }

  function ink(context, x, y, w, h, top, bottom) {
    var gradient = context.createLinearGradient(x, y, x + w, y + h);
    gradient.addColorStop(0, top);
    gradient.addColorStop(1, bottom);
    context.fillStyle = gradient;
    context.fillRect(x, y, w, h);
    context.strokeStyle = "rgba(141,190,222,.11)";
    for (var i = 6; i < w; i += 13) {
      context.beginPath();
      context.moveTo(x + i, y + (i * 7) % h);
      context.lineTo(x + i + 8, y + ((i * 7) % h) + 1);
      context.stroke();
    }
  }

  function paintStoryStamp(context, branch, x, y) {
    context.save();
    context.translate(x, y);
    context.rotate(-0.08);
    context.strokeStyle = branch.color;
    context.lineWidth = 1.4;
    context.strokeRect(-35, -17, 70, 24);
    context.textAlign = "center";
    fitText(context, branch.id, 14, 62, 0, 0, branch.color, 750);
    context.restore();
  }

  function paintHiddenPanel(context, count, endingStamp) {
    context.save();
    context.beginPath();
    context.moveTo(1188, 541);
    context.lineTo(1330, 538);
    context.lineTo(1332, 574);
    context.lineTo(1188, 579);
    context.closePath();
    context.fillStyle = "#121b24";
    context.fill();
    fitText(context, hiddenTitle, 28, 133, 1200, 568, "#f2eddd", 760);

    context.beginPath();
    context.moveTo(1028, 605);
    context.lineTo(1114, 601);
    context.lineTo(1246, 594);
    context.lineTo(1361, 591);
    context.lineTo(1408, 584);
    context.lineTo(1408, 833);
    context.lineTo(1027, 845);
    context.closePath();
    context.clip();
    ink(context, 1027, 584, 382, 262, "#0e2c4a", "#071c32");
    context.restore();

    fitText(context, "选择困难 ×" + count, 28, 198, 1048, 681, "#f2ebd7", 780);
    fitText(context, phaseLabel(count), 20, 190, 1048, 724, "#aacbd8", 650);
    if (endingStamp) context.drawImage(endingStamp, 1247, 626, 156, 156);
  }

  function paint(data, round, count, art, endingStamp) {
    var context = canvas.getContext("2d");
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#09223a";
    context.fillRect(0, 0, canvas.width, canvas.height);
    if (art) context.drawImage(art, 0, 0, 1536, 1024);

    context.save();
    context.transform(1, -0.088, 0.088, 1, 147, 402);
    ink(context, 0, 1, 720, 465, "#092542", "#091d35");
    data.scenes.forEach(function (scene, index) {
      var branch = achievementFor(round, scene);
      var column = index < 7 ? 0 : 1;
      var x = 16 + 351 * column;
      var y = 36 + (index % 7) * 61;
      fitText(context, scene.node, 21, 34, x, y, branch ? branch.color : "#8faab5", 800);
      fitText(context, scene.place, 18, 210, x + 47, y, "#f2eddd", 680);
      if (branch) {
        paintStoryStamp(context, branch, x + 306, y);
        fitText(context, branch.achievement, 19, 300, x + 47, y + 21, "#dfebef", 750);
        fitText(context, branch.tagline, 14, 300, x + 47, y + 39, "#a7c2d3", 550);
      } else {
        fitText(context, "未点亮", 15, 90, x + 47, y + 20, "#9ab8cb");
      }
    });
    context.restore();

    ink(context, 1034, 142, 213, 184, "#123b59", "#0a2d4a");
    if (round.gold.length === 5) {
      context.strokeStyle = "#f6ce7b";
      context.lineWidth = 3;
      context.strokeRect(1041, 147, 198, 172);
    }
    for (var n = 1; n <= 5; n += 1) {
      var lit = round.gold.indexOf(n) >= 0;
      fitText(context, (lit ? "◆ " : "◇ ") + goldLabel(n), 19, 186, 1047,
        172 + (n - 1) * 32, lit ? "#f7cd77" : "#9fb8c5", lit ? 730 : 500);
    }

    paintHiddenPanel(context, count, endingStamp);
  }

  function loadImage(src) {
    if (!imageLoads[src]) {
      imageLoads[src] = new Promise(function (resolve) {
        var image = new Image();
        image.onload = function () { resolve(image); };
        image.onerror = function () {
          delete imageLoads[src];
          resolve(null);
        };
        image.src = src;
      });
    }
    return imageLoads[src];
  }

  window.showShanghaiCard = function (data, round, count) {
    var endingStamp = round.variant === "hidden"
      ? {src: "./assets/ending-stamp-unlocked.png", label: "已解锁"}
      : {src: "./assets/ending-stamp-not-triggered.png", label: "未触发"};
    buildDetails(data, round, count, endingStamp);
    return Promise.all([loadImage("./assets/card-reference.jpg"), loadImage(endingStamp.src)])
      .then(function (images) { paint(data, round, count, images[0], images[1]); });
  };

  window.openShanghaiCardPreview = function () {
    return new Promise(function (resolve) {
      canvas.toBlob(function (blob) {
        if (!blob) { resolve(false); return; }
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        previewUrl = URL.createObjectURL(blob);
        document.getElementById("saved-image").src = previewUrl;
        document.getElementById("image-preview").hidden = false;
        document.getElementById("close-preview").focus();
        resolve(true);
      }, "image/png");
    });
  };

  document.getElementById("close-preview").addEventListener("click", function () {
    document.getElementById("image-preview").hidden = true;
    document.getElementById("saved-image").removeAttribute("src");
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    document.getElementById("save-card").focus();
  });
}());
