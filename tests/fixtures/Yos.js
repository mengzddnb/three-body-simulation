'use strict';


export var scriptProperties = createScriptProperties()
    // 天体参数
	.addCheckbox({
		name: 'rxz',
		label: 'rxz',
		value: false
	})
    .addSlider({
        name: 'mass1',
        label: '天体1质量',
        value: 1e6,
        min: 0,
        max: 1e8
    })
    .addSlider({
        name: 'mass2',
        label: '天体2质量',
        value: 1e6,
        min: 0,
        max: 1e8
    })
    .addSlider({
        name: 'mass3',
        label: '天体3质量',
        value: 1e6,
        min: 0,
        max: 1e8
    })
    .addSlider({
        name: 'fourthMass',
        label: '第四天体质量',
        value: 1e1,
        min: 0,
        max: 1e3
    })
    
    .addColor({
        name: 'color1',
        label: '天体1颜色',
        value: new Vec3(0.7,0.5,0.4)
    })
    .addColor({
        name: 'color2',
        label: '天体2颜色',
        value: new Vec3(0.7,0.5,0.4)
    })
    .addColor({
        name: 'color3',
        label: '天体3颜色',
        value: new Vec3(0.7,0.5,0.4)
    })
    .addColor({
        name: 'color4',
        label: '第四天体颜色',
        value: new Vec3(0.5,0.6,0.7)
    })
    
    // 引力软化
    .addSlider({
        name: 'ras',
        label: '引力软化距离',
        value: 0.1,
        min: 0.01,
        max: 0.5
    })
    .addSlider({
        name: 'kSoft',
        label: '引力软化倍数',
        value: 2.8,
        min: 1.5,
        max: 5.0
    })
    
    // 行星约束
    .addSlider({
        name: 'ky',
        label: '约束力系数ky',
        value: 1.0,
        min: 0.0,
        max: 10.0
    })
    .addSlider({
        name: 'bz',
        label: '约束距离阈值bz',
        value: 1.5,
        min: 0.1,
        max: 5.0
    })
    .addSlider({
        name: 'exy',
        label: '约束力指数exy',
        value: 1.0,
        min: 0.1,
        max: 5.0
    })
    
    // 轨迹
    .addCheckbox({
        name: 'trailen',
        label: '轨迹显示',
        value: true
    })
    .addSlider({
        name: 'trailLength',
        label: '轨迹长度',
        value: 200,
        min: 50,
        max: 400,
        integer: true
    })
    .addSlider({
        name: 'trailStartSize',
        label: '轨迹起点大小',
        value: 0.0003,
        min: 0.00001,
        max: 0.01
    })
    .addSlider({
        name: 'trailEndSize',
        label: '轨迹终点大小',
        value: 0.00004,
        min: 0.000001,
        max: 0.001
    })
    
    .addSlider({
        name: 'DD',
        label: '质心距离阈值',
        value: 8.0,
        min: 0.1,
        max: 20.0,
        integer: false
    })
    .finish();


const G = 6.67430e-11;
const dt = 0.004;
const R = scriptProperties.rr;
const r = 0.04;

// Yoshida1990
const w1 = 1.35120719196;
const w0 = -1.70241438392;
const c1 = w1/2;
const c2 = (w0 + w1)/2;
const c3 = (w0 + w1)/2;
const c4 = w1/2;
const d1 = w1;
const d2 = w0;
const d3 = w1;

let TRAIL_LENGTH = scriptProperties.trailLength;
let INITIAL_SCALE = scriptProperties.trailStartSize;
let FINAL_SCALE = scriptProperties.trailEndSize;

//初始化
const bodies = [
    { 
        x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, 
        mass: scriptProperties.mass1, 
        trail: [], 
        trailRelPos: [],
        color: scriptProperties.color1 
    },
    { 
        x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, 
        mass: scriptProperties.mass2, 
        trail: [],
        trailRelPos: [],
        color: scriptProperties.color2 
    },
    { 
        x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
        mass: scriptProperties.mass3,
        trail: [],
        trailRelPos: [],
        color: scriptProperties.color3 
    },
    { 
        x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, 
        mass: scriptProperties.fourthMass,
        trail: [],
        trailRelPos: [],
        color: scriptProperties.color4 
    }
];

let frameCount = 0;
let lastTrailenState = scriptProperties.trailen;
let trailPointsPool = [];
let needsReset = false; 


function vecLength(x, y, z) {
    return Math.sqrt(x*x + y*y + z*z);
}

function vecNormalize(x, y, z) {
    const len = vecLength(x, y, z);
    return len > 0 ? {x: x/len, y: y/len, z: z/len} : {x: 0, y: 0, z: 0};
}

//旋转
function applyRotation(x, y, z) {
    if (!scriptProperties.rxz) {
        return { x, y, z };
    }

    const angleX = -9 * shared.ty * Math.PI / 180;
    const angleY = 9 * shared.tx * Math.PI / 180;
    const angleZ = 0;

    const cosX = Math.cos(angleX);
    const sinX = Math.sin(angleX);
    const y1 = y * cosX - z * sinX;
    const z1 = y * sinX + z * cosX;
    
    const cosY = Math.cos(angleY);
    const sinY = Math.sin(angleY);
    const x2 = x * cosY + z1 * sinY;
    const z2 = -x * sinY + z1 * cosY;
    
    const cosZ = Math.cos(angleZ);
    const sinZ = Math.sin(angleZ);
    const x3 = x2 * cosZ - y1 * sinZ;
    const y3 = x2 * sinZ + y1 * cosZ;
    
    return { x: x3, y: y3, z: z2 };
}

// Aarseth
function computeAcceleration(b1, b2) {
    const dx = b2.x - b1.x;
    const dy = b2.y - b1.y;
    const dz = b2.z - b1.z;
    
    const distance = Math.max(vecLength(dx, dy, dz), 1e-5);
    const dir = vecNormalize(dx, dy, dz);
    
    const ras = scriptProperties.ras;
    const k = scriptProperties.kSoft;
    const k_ras = k * ras;
    
    const beta = 3 / (k - 1);
    const alpha = 1 - beta;
    
    let accelMagnitude;
    
    if (distance <= ras) {
        accelMagnitude = G * b2.mass * distance / Math.pow(ras, 3);
    } else if (distance < k_ras) {
        const factor = alpha + beta * (distance / ras);
        accelMagnitude = factor * G * b2.mass / (distance * distance);
    } else {
        accelMagnitude = G * b2.mass / (distance * distance);
    }
    
    return {
        x: accelMagnitude * dir.x,
        y: accelMagnitude * dir.y,
        z: accelMagnitude * dir.z
    };
}

// fy
function computeConstraintForce(body, com) {
    if (body !== bodies[3]) {
        return {x: 0, y: 0, z: 0};
    }
    
    const dx = com.x - body.x;
    const dy = com.y - body.y;
    const dz = com.z - body.z;
    const distance = Math.max(vecLength(dx, dy, dz), 1e-5);
    
    if (distance <= scriptProperties.bz) {
        return {x: 0, y: 0, z: 0};
    }
    
    const ky = scriptProperties.ky;
    const exy = scriptProperties.exy;
    const mainMass = bodies[0].mass + bodies[1].mass + bodies[2].mass;
    const forceMagnitude = ky * G * body.mass * mainMass * Math.pow(distance - scriptProperties.bz, exy);
    const dir = vecNormalize(dx, dy, dz);
    
    return {
        x: forceMagnitude * dir.x,
        y: forceMagnitude * dir.y,
        z: forceMagnitude * dir.z
    };
}

//acc
function computeAccelerations(com) {
    const accelerations = [];
    for (let i = 0; i < bodies.length; i++) {
        accelerations.push({x: 0, y: 0, z: 0});
    }
    
    for (let i = 0; i < bodies.length; i++) {
        for (let j = 0; j < bodies.length; j++) {
            if (i !== j) {
                const accel = computeAcceleration(bodies[i], bodies[j]);
                accelerations[i].x += accel.x;
                accelerations[i].y += accel.y;
                accelerations[i].z += accel.z;
            }
        }
    }
    
    for (let i = 0; i < bodies.length; i++) {
        const constraintForce = computeConstraintForce(bodies[i], com);
        accelerations[i].x += constraintForce.x / bodies[i].mass;
        accelerations[i].y += constraintForce.y / bodies[i].mass;
        accelerations[i].z += constraintForce.z / bodies[i].mass;
    }
    
    return accelerations;
}

//对象池
function getTrailPoint() {
    if (trailPointsPool.length > 0) {
        return trailPointsPool.pop();
    }
    
    const zOffset = typeof shared.gjz !== 'undefined' ? shared.gjz : 0;
    return thisScene.createLayer({
        "castshadow": false,
        "image": "models/ta.json",
        "origin": new Vec3(0, 0, -zOffset),
        "color": new Vec3(1, 1, 1),
        "alpha": 0, 
        "scale": new Vec3(INITIAL_SCALE, INITIAL_SCALE, INITIAL_SCALE),
        "visible": false,
    });
}

//创建点
function createTrailPoint(relX, relY, relZ, color) {
    const point = getTrailPoint();
    point.color = color;
    point.alpha = 0;
    point.scale = new Vec3(INITIAL_SCALE, INITIAL_SCALE, INITIAL_SCALE);
    point.visible = true;
    return point;
}

//更新点
function updateTrail(body, trailIndex, relX, relY, relZ) {
    TRAIL_LENGTH = scriptProperties.trailLength;
    INITIAL_SCALE = scriptProperties.trailStartSize;
    FINAL_SCALE = scriptProperties.trailEndSize;

    if (!body.trail[trailIndex]) {
        body.trail[trailIndex] = createTrailPoint(relX, relY, relZ, body.color);
    }
    
    body.trailRelPos[trailIndex] = {x: relX, y: relY, z: relZ};
    
    for (let i = 0; i < TRAIL_LENGTH; i++) {
        const pointIndex = (trailIndex - i + TRAIL_LENGTH) % TRAIL_LENGTH;
        if (!body.trail[pointIndex]) continue;
        
        const age = i / TRAIL_LENGTH;
        const alpha = Math.max(0, 1.0 - age);
        body.trail[pointIndex].alpha = alpha;
        
        const scaleValue = INITIAL_SCALE - (INITIAL_SCALE - FINAL_SCALE) * age;
        body.trail[pointIndex].scale = new Vec3(scaleValue, scaleValue, scaleValue);
    }
}

function updateAllTrailPositions() {
    const zOffset = typeof shared.gjz !== 'undefined' ? shared.gjz : 0;
    
    for (const body of bodies) {
        for (let i = 0; i < body.trail.length; i++) {
            if (!body.trail[i] || !body.trailRelPos[i]) continue;
            
            const relPos = body.trailRelPos[i];
            const rotated = applyRotation(relPos.x, relPos.y, relPos.z);
            
            body.trail[i].origin = new Vec3(
                rotated.x,
                rotated.y,
                rotated.z - zOffset
            );
        }
    }
}

//重置
function resetTrails(com) {
    for (const body of bodies) {
        for (const point of body.trail) {
            if (point) {
                point.visible = false;
                trailPointsPool.push(point);
            }
        }
        body.trail = [];
        body.trailRelPos = [];
        
        for (let j = 0; j < TRAIL_LENGTH; j++) {
            const relX = body.x - com.x;
            const relY = body.y - com.y;
            const relZ = body.z - com.z;
            const point = createTrailPoint(relX, relY, relZ, body.color);
            body.trail.push(point);
            body.trailRelPos.push({x: relX, y: relY, z: relZ});
        }
    }
}

// 隐藏
function hideAllTrails() {
    for (const body of bodies) {
        for (const point of body.trail) {
            if (point) point.alpha = 0;
        }
    }
}

// 清除
function clearAllTrails() {
    for (const body of bodies) {
        for (const point of body.trail) {
            if (point) {
                point.visible = false;
                trailPointsPool.push(point);
            }
        }
        body.trail = [];
        body.trailRelPos = [];
    }
    frameCount = 0;
}

//质心
function computeCenterOfMass() {
    let totalMass = 0, comX = 0, comY = 0, comZ = 0;
    
    for (const body of bodies) {
        totalMass += body.mass;
        comX += body.mass * body.x;
        comY += body.mass * body.y;
        comZ += body.mass * body.z;
    }
    
    return totalMass > 0 ? { 
        x: comX / totalMass, 
        y: comY / totalMass, 
        z: comZ / totalMass 
    } : { x: 0, y: 0, z: 0 };
}

// RST
function resetSystem() {
    bodies[0].x = 0; bodies[0].y = 1; bodies[0].z = 0;
    bodies[1].x = -0.866; bodies[1].y = -0.5; bodies[1].z = 0;
    bodies[2].x = 0.866; bodies[2].y = -0.5; bodies[2].z = 0;
    bodies[3].x = 0.1; bodies[3].y = 0.1; bodies[3].z = 0.1;
    /*
    bodies[0].mass = scriptProperties.mass1;
    bodies[1].mass = scriptProperties.mass2;
    bodies[2].mass = scriptProperties.mass3;
    bodies[3].mass = scriptProperties.fourthMass;
    
    bodies[0].color = scriptProperties.color1;
    bodies[1].color = scriptProperties.color2;
    bodies[2].color = scriptProperties.color3;
    bodies[3].color = scriptProperties.color4;
    */
    for (let i = 0; i < bodies.length; i++) {
        bodies[i].vx = (Math.random() - 0.5) * 1;
        bodies[i].vy = (Math.random() - 0.5) * 1;
        bodies[i].vz = (Math.random() - 0.5) * 1;
    }
}

export function init(value) {
    bodies[0].x = 0; bodies[0].y = 1; bodies[0].z = 0;
    bodies[1].x = -0.866; bodies[1].y = -0.5; bodies[1].z = 0;
    bodies[2].x = 0.866; bodies[2].y = -0.5; bodies[2].z = 0;
    bodies[3].x = 0.1; bodies[3].y = 0.1; bodies[3].z = 0.1;
    
    bodies[0].mass = scriptProperties.mass1;
    bodies[1].mass = scriptProperties.mass2;
    bodies[2].mass = scriptProperties.mass3;
    bodies[3].mass = scriptProperties.fourthMass;
    
    bodies[0].color = scriptProperties.color1;
    bodies[1].color = scriptProperties.color2;
    bodies[2].color = scriptProperties.color3;
    bodies[3].color = scriptProperties.color4;
    
    for (let i = 0; i < bodies.length; i++) {
        bodies[i].vx = (Math.random() - 0.5) * 1;
        bodies[i].vy = (Math.random() - 0.5) * 1;
        bodies[i].vz = (Math.random() - 0.5) * 1;
    }
    
    if (typeof shared.gjz === 'undefined') shared.gjz = -9;
    if (typeof shared.rst === 'undefined') shared.rst = 0;
    if (typeof shared.cfw === 'undefined') shared.cfw = 0;
    
    const initCom = computeCenterOfMass();
    TRAIL_LENGTH = scriptProperties.trailLength;
    INITIAL_SCALE = scriptProperties.trailStartSize;
    FINAL_SCALE = scriptProperties.trailEndSize;
    
    resetTrails(initCom);
    if (!scriptProperties.trailen) hideAllTrails();
    
    const relPositions = bodies.map(body => ({
        x: body.x - initCom.x,
        y: body.y - initCom.y,
        z: body.z - initCom.z
    }));
    
    const rotatedPositions = relPositions.map(pos => applyRotation(pos.x, pos.y, pos.z));
    
    shared.zxx = initCom.x;
    shared.zxy = initCom.y;
    shared.zxz = initCom.z;
    
    shared.xx1 = rotatedPositions[0].x;
    shared.yy1 = rotatedPositions[0].y;
    shared.zz1 = rotatedPositions[0].z;
    
    shared.xx2 = rotatedPositions[1].x;
    shared.yy2 = rotatedPositions[1].y;
    shared.zz2 = rotatedPositions[1].z;
    
    shared.xx3 = rotatedPositions[2].x;
    shared.yy3 = rotatedPositions[2].y;
    shared.zz3 = rotatedPositions[2].z;
    
    shared.xx4 = rotatedPositions[3].x;
    shared.yy4 = rotatedPositions[3].y;
    shared.zz4 = rotatedPositions[3].z;
    
    updateAllTrailPositions();
}

export function update(value) {
    shared.rxz=scriptProperties.rxz;
    if (shared.rst === 1) {
        resetSystem();
        clearAllTrails();
        shared.rst = 0;
        needsReset = true; 
    }
    if (needsReset) {
        needsReset = false;
        
        const newCom = computeCenterOfMass();
        shared.zxx = newCom.x;
        shared.zxy = newCom.y;
        shared.zxz = newCom.z;
        
        if (scriptProperties.trailen) {
            resetTrails(newCom);
        }
        const relPositions = bodies.map(body => ({
            x: body.x - newCom.x,
            y: body.y - newCom.y,
            z: body.z - newCom.z
        }));
        
        const rotatedPositions = relPositions.map(pos => applyRotation(pos.x, pos.y, pos.z));
        
        shared.xx1 = rotatedPositions[0].x;
        shared.yy1 = rotatedPositions[0].y;
        shared.zz1 = rotatedPositions[0].z;
        
        shared.xx2 = rotatedPositions[1].x;
        shared.yy2 = rotatedPositions[1].y;
        shared.zz2 = rotatedPositions[1].z;
        
        shared.xx3 = rotatedPositions[2].x;
        shared.yy3 = rotatedPositions[2].y;
        shared.zz3 = rotatedPositions[2].z;
        
        shared.xx4 = rotatedPositions[3].x;
        shared.yy4 = rotatedPositions[3].y;
        shared.zz4 = rotatedPositions[3].z;
        
        updateAllTrailPositions();
        return value;
    }
    
    frameCount++;
    let k = 1.5 * 1000 * engine.frametime / 30;
    const timeStep = dt * k;
    
    const com = computeCenterOfMass();

    const DD = scriptProperties.DD;
    shared.cfw = bodies.some(body => {
        const dx = body.x - com.x;
        const dy = body.y - com.y;
        const dz = body.z - com.z;
        return Math.sqrt(dx*dx + dy*dy + dz*dz) > DD;
    }) ? 1 : 0;

    if (scriptProperties.trailen && !lastTrailenState) {
        resetTrails(com);
    }
    lastTrailenState = scriptProperties.trailen;
    shared.gj = scriptProperties.trailen ? 1 : 0;

    // 
    // 1p
    for (const body of bodies) {
        body.x += c1 * timeStep * body.vx;
        body.y += c1 * timeStep * body.vy;
        body.z += c1 * timeStep * body.vz;
    }
    
    // 2v
    const accels1 = computeAccelerations(com);
    for (let i = 0; i < bodies.length; i++) {
        bodies[i].vx += d1 * timeStep * accels1[i].x;
        bodies[i].vy += d1 * timeStep * accels1[i].y;
        bodies[i].vz += d1 * timeStep * accels1[i].z;
    }
    
    // 3p
    for (const body of bodies) {
        body.x += c2 * timeStep * body.vx;
        body.y += c2 * timeStep * body.vy;
        body.z += c2 * timeStep * body.vz;
    }
    
    // 4v
    const accels2 = computeAccelerations(com);
    for (let i = 0; i < bodies.length; i++) {
        bodies[i].vx += d2 * timeStep * accels2[i].x;
        bodies[i].vy += d2 * timeStep * accels2[i].y;
        bodies[i].vz += d2 * timeStep * accels2[i].z;
    }
    
    // 5p
    for (const body of bodies) {
        body.x += c3 * timeStep * body.vx;
        body.y += c3 * timeStep * body.vy;
        body.z += c3 * timeStep * body.vz;
    }
    
    // 6v
    const accels3 = computeAccelerations(com);
    for (let i = 0; i < bodies.length; i++) {
        bodies[i].vx += d3 * timeStep * accels3[i].x;
        bodies[i].vy += d3 * timeStep * accels3[i].y;
        bodies[i].vz += d3 * timeStep * accels3[i].z;
    }
    
    // 7p
    for (const body of bodies) {
        body.x += c4 * timeStep * body.vx;
        body.y += c4 * timeStep * body.vy;
        body.z += c4 * timeStep * body.vz;
    }
    
    // com
    shared.zxx = com.x;
    shared.zxy = com.y;
    shared.zxz = com.z;
    
    // 轨迹处理
    if (scriptProperties.trailen) {
        const trailIndex = frameCount % TRAIL_LENGTH;
        for (let i = 0; i < bodies.length; i++) {
            const body = bodies[i];
            const relX = body.x - com.x;
            const relY = body.y - com.y;
            const relZ = body.z - com.z;
            
            if (trailIndex >= body.trail.length) {
                body.trail.push(createTrailPoint(relX, relY, relZ, body.color));
                body.trailRelPos.push({x: relX, y: relY, z: relZ});
            }
            updateTrail(body, trailIndex, relX, relY, relZ);
        }
    } else {
        hideAllTrails();
    }
    

    for (let i = 0; i < bodies.length; i++) {
        const body = bodies[i];
        const relX = body.x - com.x;
        const relY = body.y - com.y;
        const relZ = body.z - com.z;
        
        const rotated = applyRotation(relX, relY, relZ);
        
        if (i === 0) {
            shared.xx1 = rotated.x;
            shared.yy1 = rotated.y;
            shared.zz1 = rotated.z;
        } else if (i === 1) {
            shared.xx2 = rotated.x;
            shared.yy2 = rotated.y;
            shared.zz2 = rotated.z;
        } else if (i === 2) {
            shared.xx3 = rotated.x;
            shared.yy3 = rotated.y;
            shared.zz3 = rotated.z;
        } else if (i === 3) {
            shared.xx4 = rotated.x;
            shared.yy4 = rotated.y;
            shared.zz4 = rotated.z;
        }
    }
    
    // 更新所有轨迹点位置
    updateAllTrailPositions();
    
    return value;
}
