import GUI from 'lil-gui';
import * as THREE from 'three';

export interface ViewerControls {
  colorMode: 'Classification IGN' | 'Altitude';
  pointSize: number;
  maxHeight: number;
  showGround: boolean;
  showLowVeg: boolean;
  showMedVeg: boolean;
  showHighVeg: boolean;
  showBuildings: boolean;
  showWater: boolean;
  showOther: boolean;
}

export function createUI(
  material: THREE.ShaderMaterial,
  minY: number,
  maxY: number
): GUI {
  const gui = new GUI({ title: 'Contrôles LiDAR' });

  const state: ViewerControls = {
    colorMode: 'Classification IGN',
    pointSize: 2.4,
    maxHeight: Math.ceil(maxY),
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
    .add(state, 'colorMode', ['Classification IGN', 'Altitude'])
    .name('Coloration')
    .onChange((val: ViewerControls['colorMode']) => {
      material.uniforms.uColorMode.value = val === 'Classification IGN' ? 0 : 1;
    });

  renderFolder
    .add(state, 'pointSize', 0.8, 6.0, 0.1)
    .name('Taille points')
    .onChange((val: number) => {
      material.uniforms.uPointSize.value = val;
    });

  renderFolder
    .add(state, 'maxHeight', Math.floor(minY), Math.ceil(maxY) + 1, 0.5)
    .name('Altitude max (m)')
    .onChange((val: number) => {
      material.uniforms.uMaxHeightFilter.value = val;
    });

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
