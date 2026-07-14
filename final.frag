#version 330 compatibility

uniform float Timer;
uniform float uGamma;
uniform float uAmbient;
uniform float uSpecular;
uniform float uShininess;
uniform float uAOstrength;
uniform float uSunAzimuth;
uniform float uSunElevation;
uniform float uNoiseScale;
uniform float uIslandSize;
uniform float uPlainHeight;
uniform float uPlainFreq;
uniform int   uPlainOctaves;
uniform float uPlainThreshold;
uniform float uPlainTrans;
uniform float uPeakHeight;
uniform float uPeakFreq;
uniform int   uPeakOctaves;
uniform float uPeakThreshold;
uniform float uPeakTrans;
uniform float uBaseTerrianHeight;
uniform float uCameraHeight;
uniform float uCameraSpeed;
uniform float uOrbitSpeed;
uniform float uAbsorption;
uniform vec4 uWaterShallow;
uniform vec4 uWaterDeep;

uniform sampler3D Noise3;

in vec2 vST;

// ----------- Generate FBM Noise (from project 2) -----------
float genNoise(vec3 p, int octaves, bool turbulence) {
    // clamp octives to between 0 and 8
    octaves = clamp(octaves, 0, 8);
    // 0 octaves means no noise
    if (octaves == 0) return 0.0;

    float sum  = 0.0;
    float amp  = 1.0;
    float freq = 1.0;

    // loop through the number of octaves
    for (int i = 0; i < 8; i++) {
        // break if octaves exceeded
        if (i >= octaves) break;

        // take the noise sample and accumulate it keeping it within -1.0 to 1.0
        float n = texture(Noise3, p * freq).r * 3.0 - 1.0;
        sum += n * amp;

        // set frequency and amplitude for next octave
        freq *= 2.0;
        amp  *= 0.5;
    }

    // if turbulence, take absolute value 
    if (turbulence)
        sum = abs(sum);
    return sum;
}

// ----------- TERRAIN DATA -----------
float getTerrainHeight(vec2 id) {
    // zoom in and out of the noise with uNoiseScale for variety in island shapes
    vec2 p = id * uNoiseScale; 

    // distance form the center of the island
    float dist = length(id); 

    // radius of the island
    float maxRadius = uIslandSize;

    // island edge mask to taper land to water as you get further from the center
    float edgeMask = smoothstep(maxRadius, maxRadius * 0.6, dist);

    // -- CREATE BASE LAND/WATER MASK --
    // This is the base noise that controls basic land and water
    float master = texture(Noise3, vec3(p * 0.4, 0.0)).r;
    master *= edgeMask; // This tapers the land as you get further away  
    
    float peakMask = smoothstep(uPeakThreshold, uPeakTrans, master);    
    float plainsMask = smoothstep(uPlainThreshold, uPlainTrans, master) * (1.0 - peakMask);

    // -- BIOME SPECIFIC NOISE -- 
    // PEAKS
    // this noise goes from -1 to 1 so remap it to 0 to 1 with * 0.5 + 0.5. negative values are going to subtract from height.
    // using all positive noise gives a more natural look. if i wanted to continue the project i could adding a cave system.
    // i would use the negative values to carve into the terrain and create caves and overhangs
    float peaks = genNoise(vec3(p * uPeakFreq, 0.5), uPeakOctaves, false) * 0.5 + 0.5;

    // PLAINS
    float plains = genNoise(vec3(p * uPlainFreq, 0.0), uPlainOctaves, false) * 0.5 + 0.5;

    // -- COMBINE EVERYTHING INTO FINAL HEIGHT MAP --
    float h = uBaseTerrianHeight + (plains * plainsMask * uPlainHeight) + (peaks * peakMask * uPeakHeight);

    return h;
}

// ----------- MAP FUNCTION -----------
float map(vec3 p) {
    // is this point solid ground or empty air? 
    float h = getTerrainHeight(floor(p.xz));
    // if the point's y is below the terrain height, it's solid (1.0), otherwise it's empty (0.0)
    return step(p.y, h);
}

// ----------- DDA ENGINE (Based on Inigo Quilez's design) -----------
float raycast(vec3 ro, vec3 rd, out vec3 oDir) {
    vec3 pos = floor(ro);
    vec3 ri = 1.0 / rd;
    vec3 rs = sign(rd);

    // distance to the next grid boundary
    vec3 dis = (pos - ro + 0.5 + rs * 0.5) * ri;

    float res = -1.0;
    vec3 mm = vec3(0.0);

    // jump from voxel to voxel
    for(int i = 0; i < 600; i++) {
        if(map(pos) > 0.5) {
            res = 1.0; break;
        }

        // pick the shortest distance to the next wall (X, Y, or Z)
        mm = step(dis.xyz, dis.yzx) * step(dis.xyz, dis.zxy);
        dis += mm * rs * ri;
        pos += mm * rs;
    }

    // calculate exact intersection distance 't'
    vec3 mini = (pos - ro + 0.5 - 0.5 * rs) * ri;
    float t = max(mini.x, max(mini.y, mini.z));

    oDir = mm * rs; // output the hit normal for lighting
    return t * res;
}

// ----------- SHADOW RAY -----------
// second dda ray from the terrain point to the sun to determine if it's in shadow
float shadowRay(vec3 ro, vec3 rd) {
    vec3 pos = floor(ro);
    vec3 ri  = 1.0 / rd;
    vec3 rs  = sign(rd);

    vec3 dis = (pos - ro + 0.5 + rs * 0.5) * ri;

    // a shorter loop because it will stop as soon as it hits anything.
    // if it reaches 80 steps its safe to assume it hasn't hit anything given our terrain doesnt have any crazy overhangs
    // or caves.
    for (int i = 0; i < 80; i++) {
        if (map(pos) > 0.5) {
            // 0 when hit immediately, closer to 1 when hit later
            // this gives soft gradiant shadows instead of hard shadows, which looks better
            float s = float(i) / 80.0;
            return s;
        }
        // dist to next voxel boundary in each axis
        vec3 mm = step(dis.xyz, dis.yzx) * step(dis.xyz, dis.zxy);
        dis += mm * rs * ri;
        pos += mm * rs;
    }
    return 1.0; // reached sun
}


// ----------- AMBIENT OCCLUSION -----------
float getAO(vec3 pos, vec3 nor) {
    float ao = 0.0;
    for(int i = 1; i <= 3; i++) {
        ao += map(floor(pos + nor * float(i)));
    }
    return 1.0 - (ao / 3.0) * uAOstrength;
}

// ----------- CAMERA (Inigo Quilez inspired) -----------
mat3 setCamera(vec3 ro, vec3 ta) {
    vec3 cw = normalize(ta - ro);
    vec3 cp = vec3(0, 1, 0);
    vec3 cu = normalize(cross(cw, cp));
    vec3 cv = cross(cu, cw);
    return mat3(cu, cv, cw);
}

// ----------- MAIN -----------
void main() {
    // COLOR PALETTE
    vec3 skyCol =            vec3(0.5, 0.6, 0.8);
    vec3 rockLow  =          vec3(0.07);                vec3 rockMid =      vec3(0.1);                 vec3 rockHigh =      vec3(0.17);  
    vec3 grassLow =          vec3(0.1, 0.32, 0.07);     vec3 grassMid =     vec3(0.1, 0.25, 0.05);     vec3 grassHigh =     vec3(0.15, 0.25, 0.05);
    vec3 dirtLow =           vec3(0.12, 0.09, 0.07);    vec3 dirtMid =      vec3(0.2, 0.15, 0.1);      vec3 dirtHigh =      vec3(0.3, 0.25, 0.15);
    vec3 waterSideShallow =  vec3(0.0, 0.3, 0.7);       vec3 waterSideMid = vec3(0.0, 0.15, 0.5);      vec3 waterSideDeep = vec3(0.0, 0.055, 0.25);
    vec3 waterShallow =      uWaterShallow.rgb;         vec3 waterMid =     vec3(0.0, 0.09, 0.35);     vec3 waterDeep =     uWaterDeep.rgb;             vec3 waterVeryDeep = vec3(0.0, 0.01, 0.05);
    vec3 beach =             vec3(0.8, 0.7, 0.5); 
    vec3 snow =              vec3(0.9, 0.9, 1.0);
    vec3 baseCol;

    // initialize final color and terrain color
    vec3 finalCol = skyCol;
    vec3 terrainColRaw = vec3(0.0);
    vec3 terrainCol = vec3(0.0);

    // CAMERA SETUP (we are rotating in a spiral pattern around the island for a cinematic flyover)
    vec2 uv = vST * 2.0 - 1.0;
    float orbitSpeed = Timer * uOrbitSpeed;    
    float radius = 970.0 - Timer * uCameraSpeed;
    vec3 ro = vec3(cos(orbitSpeed) * radius, uCameraHeight, sin(orbitSpeed) * radius);
    // look at the center of the island and down to show terrain
    vec3 ta = vec3(-800.0, -600.0, 1.0);
    mat3 cam = setCamera(ro, ta);
    vec3 rd = cam * normalize(vec3(uv, 2.0));

    // CREATE WATER PLANE
    // a set height creates a plane in space
    float waterLevel = 7.5;
    // this initializes tWater a value that is used to determine if the ray is hitting the water plane
    // or the terrain first. if the ray is going downwards (rd.y < 0) we calculate the intersection with the water plane, otherwise we set it to -1 to ignore it
    float tWater = (rd.y < 0.0) ? (waterLevel - ro.y) / rd.y : -1.0;

    // START RAYCASTING VOXEL WORLD
    vec3 norDir;
    float tTerrain = raycast(ro, rd, norDir);

    // aerial fog based on distance to terrain, seporated from water so we don't get underwater fog
    float terrainDist = (tTerrain > 0.0) ? tTerrain : 1000.0;
    float aerialFog = smoothstep(225.0, 350.0, terrainDist);


    // PROCEDURAL TERRAIN COLORS (Calculated first because water color is blended with underwater terrain color)
    if(tTerrain > 0.0) {
        vec3 pos = ro + rd * tTerrain;
        vec3 nor = -norDir;      
        // we know exactly where each block is so we can assign colors based on height and whether it's a side or top face     
        // this looks like bad branching but this method actually doubled the performance compared to masking in my testing (in an earlier simple version).   
        // SIDES
        if(nor.y < 0.5) {
            if      (pos.y < 4.0)  baseCol = waterVeryDeep;
            else if (pos.y < 5.0)  baseCol = waterSideDeep;
            else if (pos.y < 6.0)  baseCol = waterSideMid;
            else if (pos.y < 7.5)  baseCol = waterSideShallow; // half way up the sand
            else if (pos.y < 8.0)  baseCol = beach;
            else if (pos.y < 11.0) baseCol = dirtLow;
            else if (pos.y < 14.0) baseCol = dirtMid;
            else if (pos.y < 17.0) baseCol = dirtHigh;
            else if (pos.y < 19.0) baseCol = rockLow;
            else if (pos.y < 21.0) baseCol = rockMid;
            else if (pos.y > 29.0) baseCol = snow;
            else                   baseCol = rockHigh;
        } 
        // TOPS
        else { 
            if      (pos.y < 5.5)  baseCol = waterDeep;
            else if (pos.y < 6.5)  baseCol = waterMid;
            else if (pos.y < 7.5)  baseCol = waterShallow;
            else if (pos.y < 8.5)  baseCol = beach;
            else if (pos.y < 11.5) baseCol = grassLow;
            else if (pos.y < 14.5) baseCol = grassMid;
            else if (pos.y < 17.5) baseCol = grassHigh;
            else if (pos.y < 19.5) baseCol = rockLow;
            else if (pos.y < 21.5) baseCol = rockMid;
            else if (pos.y > 24.5) baseCol = snow;
            else                   baseCol = rockHigh;
        }

        // -- TERRAIN LIGHTING --
        // calculate light direction from sun elevation and azimuth using spherical coordinates (Unreal Engine inspired)
        vec3 lightDir = normalize(vec3(cos(uSunElevation)*cos(uSunAzimuth), sin(uSunElevation), cos(uSunElevation)*sin(uSunAzimuth)));
        float shadow = smoothstep(0.0, 1.0, shadowRay(pos + nor * 0.5, lightDir));
        float lighting = uAmbient + max(dot(nor, lightDir), 0.0) * shadow;

        // apply ambient occlusion to add depth to crevices
        lighting *= getAO(pos, nor);

        terrainColRaw = baseCol * lighting;
        terrainCol = mix(terrainColRaw, skyCol, aerialFog);
        finalCol = terrainCol;
    }    
   
    // -------- WATER -----------
    // only render water if it's closer to the camera than the terrain
    if(tWater > 0.0 && (tTerrain < 0.0 || tWater < tTerrain)) {        
        vec3 waterPos = ro + rd * tWater;
        
        // ABSORPTION (BEER-LAMBERT LAW)
        // depth is the distance between the water surface and the ground beneath it
        float depth = (tTerrain > 0.0) ? (tTerrain - tWater) : 100.0;
        // exponential absorption for the deep blue look
        float absorption = 1.0 - exp(-depth * uAbsorption);   
        // blend terrain color with water color based on absorption
        vec3 waterCol = mix(waterShallow, waterDeep, absorption);        
        finalCol = mix(terrainColRaw, waterCol, absorption);        

        // WAVE BUMP MAPPING
        // prime frequences to avoid repeating patterns
        float freq1 = 0.13; 
        float freq2 = 0.31; 

        // slow large waves and faster smaller waves
        float waveSpeed1 = 5.0; 
        float waveSpeed2 = 10.0; 

        // large slow base movement
        float n1 = genNoise(vec3(waterPos.xz * freq1, Timer * waveSpeed1), 2, false);

        // faster, smaller detail (zx to make it different from the first noise and avoid repetition)
        float n2 = genNoise(vec3(waterPos.zx * freq2 + 17.4, Timer * waveSpeed2), 2, false);        
        
        // could add uniforms to control waves but for now just hardcoded at a reasonable level that looks good
        vec3 wavyNormal = normalize(vec3(n1 * 0.14 + n2 * 0.03, 1.0, n1 * 0.05 + n2 * 0.14));

        //  SPECULAR (BLINN-PHONG)
        vec3 lightDir = normalize(vec3(cos(uSunElevation)*cos(uSunAzimuth), sin(uSunElevation), cos(uSunElevation)*sin(uSunAzimuth)));
        vec3 halfVec  = normalize(lightDir - rd); 
        float spec    = pow(max(dot(wavyNormal, halfVec), 0.0), uShininess) * uSpecular;        
        
        // hard cap specular to a reasonable level so it doesn't become blinding
        finalCol += spec * 0.5; 

        // linear fog that effects the water surface to blend it with the sky at a distance
        // this is very tricky and needs to be done in isolation because global fog will effect
        // under the water as well. we really want the terrain fog and the water fog to blend
        // together seamlessly at their point of intersection or it looks terrible.
        float waterSurfaceFog = smoothstep(180.0, 360.0, tWater);
        finalCol = mix(finalCol, skyCol, waterSurfaceFog);
    }

    // adjust final gamma for your specific screen :)
    gl_FragColor = vec4(pow(finalCol, vec3(uGamma)), 1.0);
}