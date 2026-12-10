uniform int uColorMode;

varying float vHeightNorm;
varying float vClassification;

vec3 classificationColor(float cls) {
  int c = int(cls + 0.5);
  if (c == 2) return vec3(0.486, 0.455, 0.408); // Sol (#7c7468)
  if (c == 3) return vec3(0.518, 0.800, 0.086); // Végétation basse (#84cc16)
  if (c == 4) return vec3(0.133, 0.773, 0.369); // Végétation moyenne (#22c55e)
  if (c == 5) return vec3(0.082, 0.502, 0.239); // Végétation haute (#15803d)
  if (c == 6) return vec3(0.976, 0.451, 0.086); // Bâtiment (#f97316)
  if (c == 9) return vec3(0.055, 0.647, 0.914); // Eau (#0ea5e9)
  return vec3(0.580, 0.639, 0.722);             // Autre (#94a3b8)
}

vec3 altitudeGradient(float t) {
  vec3 c0 = vec3(0.118, 0.227, 0.541); // Bleu profond
  vec3 c1 = vec3(0.024, 0.714, 0.831); // Cyan
  vec3 c2 = vec3(0.133, 0.773, 0.369); // Vert
  vec3 c3 = vec3(0.980, 0.800, 0.082); // Jaune
  vec3 c4 = vec3(0.937, 0.267, 0.267); // Rouge

  if (t < 0.25) return mix(c0, c1, t / 0.25);
  if (t < 0.50) return mix(c1, c2, (t - 0.25) / 0.25);
  if (t < 0.75) return mix(c2, c3, (t - 0.50) / 0.25);
  return mix(c3, c4, (t - 0.75) / 0.25);
}

void main() {
  vec2 centered = gl_PointCoord - 0.5;
  if (dot(centered, centered) > 0.25) {
    discard;
  }

  vec3 color = (uColorMode == 0)
    ? classificationColor(vClassification)
    : altitudeGradient(vHeightNorm);

  gl_FragColor = vec4(color, 1.0);
}
