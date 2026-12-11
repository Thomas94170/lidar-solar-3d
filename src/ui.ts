import GUI from 'lil-gui';
import * as THREE from 'three';

export type ColorModeName = 'Classification IGN' | 'Altitude' | 'Potentiel Solaire';
export type CameraPreset = 'overview' | 'top' | 'street';

export interface ViewerControls {
  colorMode: ColorModeName;
  pointSize: number;
  minHeight: number;
  maxHeight: number;
  sunHour: number;
  sunMonth: number;
  showGround: boolean;
  showLowVeg: boolean;
  showMedVeg: boolean;
  showHighVeg: boolean;
  showBuildings: boolean;
  showWater: boolean;
  showOther: boolean;
}

export interface UIOptions {
  material: THREE.ShaderMaterial;
  minY: number;
  maxY: number;
  initialHour: number;
  initialMonth: number;
  initialColorMode?: ColorModeName;
  onSunChange: (hour: number, month: number) => void;
  onColorModeChange: (mode: ColorModeName) => void;
  onCameraPreset: (preset: CameraPreset) => void;
}

export function createUI(options: UIOptions): GUI {
  const {
    material,
    minY,
    maxY,
    initialHour,
    initialMonth,
    initialColorMode = 'Classification IGN',
    onSunChange,
    onColorModeChange,
    onCameraPreset,
  } = options;
  const gui = new GUI({ title: 'Contrôles LiDAR' });

  const state: ViewerControls = {
    colorMode: initialColorMode,
    pointSize: 2.4,
    minHeight: Math.floor(minY),
    maxHeight: Math.ceil(maxY),
    sunHour: initialHour,
    sunMonth: initialMonth,
    showGround: true,
    showLowVeg: true,
    showMedVeg: true,
    showHighVeg: true,
    showBuildings: true,
    showWater: true,
    showOther: true,
  };

  const syncClassVisibility = () => {
    const arr = material.uniforms.uClassVisibility.value as number[];
    arr[0] = state.showGround ? 1.0 : 0.0;
    arr[1] = state.showLowVeg ? 1.0 : 0.0;
    arr[2] = state.showMedVeg ? 1.0 : 0.0;
    arr[3] = state.showHighVeg ? 1.0 : 0.0;
    arr[4] = state.showBuildings ? 1.0 : 0.0;
    arr[5] = state.showWater ? 1.0 : 0.0;
    arr[6] = state.showOther ? 1.0 : 0.0;
  };

  const renderFolder = gui.addFolder('Rendu');
  renderFolder
    .add(state, 'colorMode', ['Classification IGN', 'Altitude', 'Potentiel Solaire'])
    .name('Coloration')
    .onChange((val: ColorModeName) => {
      if (val === 'Classification IGN') material.uniforms.uColorMode.value = 0;
      else if (val === 'Altitude') material.uniforms.uColorMode.value = 1;
      else material.uniforms.uColorMode.value = 2;
      onColorModeChange(val);
    });

  renderFolder
    .add(state, 'pointSize', 0.8, 6.0, 0.1)
    .name('Taille points')
    .onChange((val: number) => {
      material.uniforms.uPointSize.value = val;
    });

  renderFolder
    .add(state, 'minHeight', Math.floor(minY), Math.ceil(maxY) + 1, 0.5)
    .name('Altitude min (m)')
    .onChange((val: number) => {
      material.uniforms.uMinHeightFilter.value = val;
    });

  renderFolder
    .add(state, 'maxHeight', Math.floor(minY), Math.ceil(maxY) + 1, 0.5)
    .name('Altitude max (m)')
    .onChange((val: number) => {
      material.uniforms.uMaxHeightFilter.value = val;
    });

  const solarFolder = gui.addFolder('Simulation Solaire');
  solarFolder
    .add(state, 'sunHour', 6, 21, 0.25)
    .name('Heure')
    .onChange(() => onSunChange(state.sunHour, state.sunMonth));

  solarFolder
    .add(state, 'sunMonth', 1, 12, 1)
    .name('Mois (1-12)')
    .onChange(() => onSunChange(state.sunHour, state.sunMonth));

  const cameraActions = {
    overview: () => onCameraPreset('overview'),
    top: () => onCameraPreset('top'),
    street: () => onCameraPreset('street'),
  };
  const cameraFolder = gui.addFolder('Caméra');
  cameraFolder.add(cameraActions, 'overview').name('Vue générale (3/4)');
  cameraFolder.add(cameraActions, 'top').name('Vue zénithale (2D)');
  cameraFolder.add(cameraActions, 'street').name('Vue rasante (Toits)');

  const classFolder = gui.addFolder('Classes IGN');
  classFolder.add(state, 'showBuildings').name('Bâtiments (6)').onChange(syncClassVisibility);
  classFolder.add(state, 'showHighVeg').name('Végétation haute (5)').onChange(syncClassVisibility);
  classFolder.add(state, 'showMedVeg').name('Végétation moy. (4)').onChange(syncClassVisibility);
  classFolder.add(state, 'showLowVeg').name('Végétation basse (3)').onChange(syncClassVisibility);
  classFolder.add(state, 'showGround').name('Sol (2)').onChange(syncClassVisibility);
  classFolder.add(state, 'showWater').name('Eau (9)').onChange(syncClassVisibility);
  classFolder.add(state, 'showOther').name('Autres').onChange(syncClassVisibility);

  return gui;
}
