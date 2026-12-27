import * as THREE from "./vendor/three.mjs";

function parseGLB(buffer) {
  const header = new DataView(buffer);
  if (header.getUint32(0, true) !== 0x46546c67 || header.getUint32(4, true) !== 2) {
    throw new Error("模型文件格式不正确");
  }
  let json;
  let binaryOffset;
  for (let offset = 12; offset + 8 <= buffer.byteLength;) {
    const size = header.getUint32(offset, true);
    const kind = header.getUint32(offset + 4, true);
    const start = offset + 8;
    if (kind === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, start, size)));
    if (kind === 0x004e4942) binaryOffset = start;
    offset = start + size;
  }
  if (!json?.extras?.sh2050?.cityRecipe || binaryOffset === undefined) throw new Error("找不到城市模型数据");

  const types = {5126: Float32Array, 5125: Uint32Array, 5123: Uint16Array, 5121: Uint8Array};
  const widths = {SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16};
  const access = index => {
    const item = json.accessors[index];
    const view = json.bufferViews[item.bufferView];
    const size = widths[item.type];
    const offset = binaryOffset + (view.byteOffset ?? 0) + (item.byteOffset ?? 0);
    return new THREE.BufferAttribute(new types[item.componentType](buffer, offset, item.count * size), size, item.normalized ?? false);
  };
  return {json, access, binaryOffset};
}

function modelMaterial(spec, isLandmark) {
  const uniforms = Object.fromEntries(Object.entries(spec.uniforms).map(([key, value]) => [key, {
    value: value?.kind === "v2" ? new THREE.Vector2(...value.value)
      : value?.kind === "v3" ? new THREE.Vector3(...value.value) : value
  }]));
  let vertexShader = spec.vertexShader;
  if (isLandmark) {
    const cityFade = vertexShader.slice(0, vertexShader.indexOf("attribute float brightness"));
    vertexShader = cityFade + `
      attribute float brightness, size, phase;
      uniform float time, gain, displayBoost, isSingle, overviewLevel;
      varying float alpha;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.);
        vec4 view = viewMatrix * world;
        gl_Position = projectionMatrix * view;
        float rawSize = size * 210. * projectionMatrix[1][1] * .45 * displayBoost / max(12., -view.z);
        gl_PointSize = clamp(rawSize, 1., 4.2);
        float pointEnergy = min(1., pow(rawSize / max(gl_PointSize, .001), 2.));
        alpha = brightness * gain * (1. + .45 * overviewLevel) * (.83 + .17 * sin(time * .7 + phase))
          * mix(cityFade(world.xz), 1., isSingle) * pointEnergy;
      }
    `;
    uniforms.displayBoost = {value: 1};
    uniforms.isSingle = {value: 0};
    uniforms.overviewLevel = {value: 0};
  }
  return new THREE.ShaderMaterial({...spec, uniforms, vertexShader});
}

const maxScale = {
  "grand-opera": 4.8, "thousand-trees": 6.6, "jing-an-temple": 8.8,
  "west-bund-dream-center": 7.8, "indoor-botanic": 8.2, "hongqiao-station": 2.8,
  bund: 5.2, "people-square": 7, "suzhou-creek": 8.2, yuyuan: 10,
  "wukang-road": 8.8, "yangpu-riverside": 7.8, "dishui-lake": 6.6,
  "cpc-first-congress": 10, "lane-renewal": 10
};

function createRoofUpdater(roofMesh, roofData, rules) {
  const origin = new THREE.Vector3();
  const dimensions = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const matrix = new THREE.Matrix4();
  let previous;
  return (target, scale) => {
    const {x, z} = target;
    if (previous && Math.hypot(x - previous.x, z - previous.z) < 4 * scale
        && Math.abs(scale - previous.scale) < .04 * scale) return;
    const spread = 150 * scale;
    let count = 0;
    for (let i = 0; i < roofData.length && count < rules.visibleLimit; i += 6) {
      const px = roofData[i];
      const pz = roofData[i + 2];
      const width = roofData[i + 3];
      const depth = roofData[i + 5];
      if (width > rules.maxProxyWidth || depth > rules.maxProxyDepth
          || Math.abs(px - x) >= spread || Math.abs(pz - z) >= spread
          || rules.footprints.some(area => Math.abs(px - area.x) < area.rx + width / 2
            && Math.abs(pz - area.z) < area.rz + depth / 2)) continue;
      origin.set(px, roofData[i + 1], pz);
      dimensions.set(width, roofData[i + 4], depth);
      roofMesh.setMatrixAt(count++, matrix.compose(origin, rotation, dimensions));
    }
    roofMesh.count = count;
    roofMesh.instanceMatrix.needsUpdate = true;
    previous = {x, z, scale};
  };
}

export async function loadCityModel(url) {
  // Load the original GLB in parts to stay below the GitHub file limit.
  const partSize = 16777216;
  const buffer = new ArrayBuffer(127951188);
  const bytes = new Uint8Array(buffer);
  await Promise.all(Array.from({length: Math.ceil(bytes.length / partSize)}, async (_, i) => {
    const response = await fetch(url + "." + i + ".bin");
    if (!response.ok) throw new Error("找不到三维城市模型");
    const part = new Uint8Array(await response.arrayBuffer());
    const start = i * partSize;
    if (part.length !== Math.min(partSize, bytes.length - start)) throw new Error("模型下载不完整，请重试");
    bytes.set(part, start);
  }));
  const {json, access, binaryOffset} = parseGLB(buffer);
  const meta = json.extras.sh2050;
  const root = new THREE.Group();
  const landmarks = new Map();
  const scenery = [];
  let updateRoofs;
  let annotation;

  for (const node of json.nodes) {
    const record = node.extras.sh2050;
    const part = json.meshes[node.mesh].primitives[0];
    let object;
    if (record.kind === "cityBodies") {
      object = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1),
        modelMaterial(record.shader, false), meta.cityRecipe.visibleLimit);
      object.count = 0;
      object.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      updateRoofs = createRoofUpdater(object, access(meta.cityRecipe.roofVolumesAccessor).array, meta.cityRecipe);
    } else if (record.kind === "annotation") {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", access(part.attributes.POSITION));
      geometry.setAttribute("uv", access(part.attributes.TEXCOORD_0));
      geometry.setIndex(access(part.indices));
      const view = json.bufferViews[json.images[0].bufferView];
      const image = new Blob([new Uint8Array(buffer, binaryOffset + (view.byteOffset ?? 0), view.byteLength)], {type: "image/png"});
      const imageURL = URL.createObjectURL(image);
      try {
        const texture = await new THREE.TextureLoader().loadAsync(imageURL);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.flipY = false;
        texture.needsUpdate = true;
        object = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
          map: texture, transparent: true, side: THREE.DoubleSide, depthTest: false, depthWrite: false
        }));
        annotation = object;
      } finally {
        URL.revokeObjectURL(imageURL);
      }
    } else {
      const geometry = new THREE.BufferGeometry();
      for (const [semantic, index] of Object.entries(part.attributes)) {
        geometry.setAttribute(record.attributeMapping[semantic] ?? semantic.toLowerCase(), access(index));
      }
      if (part.indices !== undefined) geometry.setIndex(access(part.indices));
      const material = modelMaterial(record.shader, record.kind === "landmark");
      object = part.mode === 0 ? new THREE.Points(geometry, material) : new THREE.LineSegments(geometry, material);
    }
    if (node.translation) object.position.fromArray(node.translation);
    if (node.scale) object.scale.fromArray(node.scale);
    if (node.rotation) object.quaternion.fromArray(node.rotation);
    object.frustumCulled = false;
    object.name = node.name;
    object.renderOrder = record.renderOrder ?? 0;
    if (record.kind === "landmark") landmarks.set(record.record.id, {object, record: record.record});
    if (record.kind !== "annotation") scenery.push(object);
    root.add(object);
  }

  return {
    root, landmarks, camera: meta.camera,
    update(camera, target, focused) {
      const distance = camera.position.distanceTo(target);
      const scale = THREE.MathUtils.clamp(distance / 160, 1, 12);
      const detail = 1 - THREE.MathUtils.smoothstep(distance, 270, 700);
      updateRoofs(target, scale);
      for (const object of scenery) {
        const uniforms = object.material.uniforms;
        if (uniforms.cityFocus) uniforms.cityFocus.value.set(target.x, target.z);
        if (uniforms.cityScale) uniforms.cityScale.value = scale;
        if (uniforms.cityDetail) uniforms.cityDetail.value = detail;
      }
      for (const [id, {object, record}] of landmarks) {
        const d = camera.position.distanceTo(object.position);
        const tower = id === "shanghai-tower" || id === "oriental-pearl";
        const far = THREE.MathUtils.smoothstep(d, 1550, 4500);
        const size = tower
          ? 1 + 1.7 * THREE.MathUtils.smoothstep(d, 180, 1550) + 7.3 * far
          : THREE.MathUtils.lerp(record.nearScale, maxScale[id] ?? record.nearScale, THREE.MathUtils.smoothstep(d, 70, 1150));
        object.scale.setScalar(size * 1.5);
        object.material.uniforms.displayBoost.value = size;
        object.material.uniforms.overviewLevel.value = tower ? far : 0;
      }
      if (annotation) {
        annotation.visible = focused === meta.relocation?.id;
        annotation.quaternion.copy(camera.quaternion);
      }
    }
  };
}

export function createCityRenderer(canvas) {
  const renderer = new THREE.WebGLRenderer({canvas, antialias: false, powerPreference: "high-performance"});
  renderer.setClearColor("#01040c");
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.35));
  if (!renderer.capabilities.isWebGL2 || !renderer.extensions.has("EXT_color_buffer_float")) return renderer;

  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  const base = new THREE.WebGLRenderTarget(1, 1, {type: THREE.HalfFloatType});
  const horizontal = new THREE.WebGLRenderTarget(1, 1, {depthBuffer: false});
  const vertical = new THREE.WebGLRenderTarget(1, 1, {depthBuffer: false});
  const stage = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const vertexShader = "varying vec2 v; void main(){v=uv;gl_Position=vec4(position.xy,0.,1.);}";
  const blur = new THREE.ShaderMaterial({
    depthTest: false, depthWrite: false, vertexShader,
    uniforms: {source: {value: base.texture}, direction: {value: new THREE.Vector2()}},
    fragmentShader: `
      varying vec2 v;
      uniform sampler2D source;
      uniform vec2 direction;
      void main() {
        vec3 c = texture2D(source, v).rgb * .227;
        c += (texture2D(source, v+direction*1.385).rgb + texture2D(source, v-direction*1.385).rgb) * .316;
        c += (texture2D(source, v+direction*3.23).rgb + texture2D(source, v-direction*3.23).rgb) * .0705;
        gl_FragColor = vec4(c, 1.);
      }
    `
  });
  const composite = new THREE.ShaderMaterial({
    depthTest: false, depthWrite: false, vertexShader,
    uniforms: {base: {value: base.texture}, glow: {value: vertical.texture}},
    fragmentShader: `
      varying vec2 v;
      uniform sampler2D base, glow;
      void main() {
        vec3 c = texture2D(base, v).rgb + texture2D(glow, v).rgb * .78;
        c *= 1. - dot(v-.5, v-.5) * .4;
        gl_FragColor = vec4(vec3(1.) - exp(-c), 1.);
      }
    `
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), blur);
  stage.add(quad);
  return {
    setSize(width, height, updateStyle) {
      renderer.setSize(width, height, updateStyle);
      const ratio = renderer.getPixelRatio();
      base.setSize(Math.floor(width * ratio), Math.floor(height * ratio));
      for (const target of [horizontal, vertical]) target.setSize(Math.max(1, base.width >> 2), Math.max(1, base.height >> 2));
    },
    render(scene, view) {
      renderer.setRenderTarget(base);
      renderer.render(scene, view);
      quad.material = blur;
      blur.uniforms.source.value = base.texture;
      blur.uniforms.direction.value.set(2 / horizontal.width, 0);
      renderer.setRenderTarget(horizontal);
      renderer.render(stage, camera);
      blur.uniforms.source.value = horizontal.texture;
      blur.uniforms.direction.value.set(0, 2 / horizontal.height);
      renderer.setRenderTarget(vertical);
      renderer.render(stage, camera);
      quad.material = composite;
      renderer.setRenderTarget(null);
      renderer.render(stage, camera);
    }
  };
}
