import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { loadLidarBin } from './lidarLoader';
import { createUI } from './ui';
import vertexShader from './shaders/point.vert.glsl?raw';
import fragmentShader from './shaders/point.frag.glsl?raw';

async function init(): Promise<void> {
  const container = document.getElementById('app');
  const statsEl = document.getElementById('stats');
  if (!container || !statsEl) return;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#0b1120');

  const camera = new THREE.PerspectiveCamera(
    55,
    window.innerWidth / window.innerHeight,
    0.5,
    3000
  );
  camera.position.set(160, 120, 180);

  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  const pixelRatio = Math.min(window.devicePixelRatio, 2);
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  container.appendChild(renderer.domElement);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.06;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.target.set(0, 6, 0);
  controls.update();

  const grid = new THREE.GridHelper(320, 32, 0x334155, 0x1e293b);
  grid.position.y = -0.05;
  scene.add(grid);

  let pointsMesh: THREE.Points | null = null;
  let pointMaterial: THREE.ShaderMaterial | null = null;

  try {
    const { geometry, metadata } = await loadLidarBin(`${import.meta.env.BASE_URL}sample.bin`);

    pointMaterial = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        uPointSize: { value: 2.4 },
        uPixelRatio: { value: pixelRatio },
        uMinY: { value: metadata.minY },
        uMaxY: { value: metadata.maxY },
        uMaxHeightFilter: { value: Math.ceil(metadata.maxY) },
        uColorMode: { value: 0 },
        uClassVisibility: { value: [1, 1, 1, 1, 1, 1, 1] },
      },
    });

    pointsMesh = new THREE.Points(geometry, pointMaterial);
    scene.add(pointsMesh);

    createUI(pointMaterial, metadata.minY, metadata.maxY);

    statsEl.textContent =
      `${metadata.pointCount.toLocaleString('fr-FR')} points · ` +
      `Alt. ${metadata.minY.toFixed(1)}m → ${metadata.maxY.toFixed(1)}m · ` +
      `Origine L93 (${metadata.originX.toFixed(0)}, ${metadata.originY.toFixed(0)})`;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    statsEl.textContent = `Erreur : ${message}`;
    console.error(err);
  }

  const onResize = () => {
    const pr = Math.min(window.devicePixelRatio, 2);
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(pr);
    renderer.setSize(window.innerWidth, window.innerHeight);
    if (pointMaterial) {
      pointMaterial.uniforms.uPixelRatio.value = pr;
    }
  };
  window.addEventListener('resize', onResize);

  let rafId = 0;
  const animate = () => {
    rafId = requestAnimationFrame(animate);
    controls.update();
    renderer.render(scene, camera);
  };
  animate();

  window.addEventListener('beforeunload', () => {
    cancelAnimationFrame(rafId);
    window.removeEventListener('resize', onResize);
    controls.dispose();
    if (pointsMesh) {
      pointsMesh.geometry.dispose();
    }
    pointMaterial?.dispose();
    renderer.dispose();
  });
}

init();
