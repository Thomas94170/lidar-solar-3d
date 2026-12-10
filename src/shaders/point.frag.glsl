uniform int uColorMode;
uniform vec3 uSunDir;

varying float vHeightNorm;
varying float vClassification;
varying vec3 vNormal;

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

vec3 solarGradient(float irradiance) {
  vec3 c0 = vec3(0.118, 0.106, 0.294); // Ombre / Nord (#1e1b4b)
  vec3 c1 = vec3(0.616, 0.090, 0.302); // Faible (#9d174d)
  vec3 c2 = vec3(0.976, 0.451, 0.086); // Moyen (#f97316)
  vec3 c3 = vec3(0.980, 0.800, 0.082); // Optimal (#facc15)

  if (irradiance < 0.33) return mix(c0, c1, irradiance / 0.33);
  if (irradiance < 0.66) return mix(c1, c2, (irradiance - 0.33) / 0.33);
  return mix(c2, c3, (irradiance - 0.66) / 0.34);
}

vec3 solarPotentialColor(float cls, vec3 normal) {
  int c = int(cls + 0.5);
  if (c == 6 && normal.y > 0.35) {
    if (uSunDir.y <= 0.05) {
      return vec3(0.10, 0.14, 0.25);
    }
    float irradiance = clamp(dot(normalize(normal), normalize(uSunDir)), 0.0, 1.0);
    return solarGradient(irradiance);
  }
  if (c == 3 || c == 4 || c == 5) {
    return vec3(0.14, 0.24, 0.20);
  }
  return vec3(0.20, 0.24, 0.31);
}

void main() {
  vec2 centered = gl_PointCoord - 0.5;
  if (dot(centered, centered) > 0.25) {
    discard;
  }

  vec3 color;
  if (uColorMode == 0) {
    color = classificationColor(vClassification);
  } else if (uColorMode == 1) {
    color = altitudeGradient(vHeightNorm);
  } else {
    color = solarPotentialColor(vClassification, vNormal);
  }

  gl_FragColor = vec4(color, 1.0);
}
