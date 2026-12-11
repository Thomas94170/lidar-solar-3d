attribute float aClassification;
attribute vec3 aNormal;

uniform float uPointSize;
uniform float uPixelRatio;
uniform float uMinY;
uniform float uMaxY;
uniform float uMinHeightFilter;
uniform float uMaxHeightFilter;
uniform float uClassVisibility[7];

varying float vHeightNorm;
varying float vClassification;
varying vec3 vNormal;

int classToIndex(float cls) {
  int c = int(cls + 0.5);
  if (c == 2) return 0; // Sol
  if (c == 3) return 1; // Végétation basse
  if (c == 4) return 2; // Végétation moyenne
  if (c == 5) return 3; // Végétation haute
  if (c == 6) return 4; // Bâtiment
  if (c == 9) return 5; // Eau
  return 6;             // Autre
}

void main() {
  int idx = classToIndex(aClassification);
  float visible = uClassVisibility[idx];

  if (visible < 0.5 || position.y < uMinHeightFilter || position.y > uMaxHeightFilter) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }

  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;

  float dist = max(-mvPosition.z, 1.0);
  gl_PointSize = clamp(uPointSize * uPixelRatio * (160.0 / dist), 1.5, 14.0);

  float span = max(uMaxY - uMinY, 0.001);
  vHeightNorm = clamp((position.y - uMinY) / span, 0.0, 1.0);
  vClassification = aClassification;
  vNormal = aNormal;
}
