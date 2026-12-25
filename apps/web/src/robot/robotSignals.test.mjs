import test from 'node:test';
import assert from 'node:assert/strict';
import {robotMatch, robotCompanion, robotBindings, isRobotSource, robotChannels} from './robotSignals.ts';

const ch = (id,topic,schemaName) => ({id, topic, schemaName, encoding:schemaName?'cdr':'json'});
test('robots with identical topics never borrow measurements, commands or tool poses',()=>{
  const robots=[ch(0,"/a/joint_states"),ch(1,"/b/joint_states"),ch(2,"/b/joint_commands")];
  assert.equal(robotMatch("joints",robots),undefined);
  assert.equal(robotCompanion("jointCommand",robots,robots[0]),undefined);
  assert.deepEqual(robotBindings({type:"joints",bindId:1},robots),[1,2]);
  assert.equal(robotCompanion("poseCommand",[ch(1,"/b/left/target_pose")],ch(0,"/a/left/tool_pose")),undefined);
});
const source = [
  ch(0,'/arm/joint_commands','sensor_msgs/msg/JointState'),
  ch(1,' /Arm/JOINT_states ','sensor_msgs/msg/JointState'),
  ch(2,'/arm/cam','sensor_msgs/msg/Image'),
  ch(3,'/arm/robot_description'),
  ch(4,'/right/target_pose'),
  ch(5,'/left/tool_pose'),
  ch(6,'/left/target_pose'),
  ch(7,'/right/tool_pose'),
];
test('robot binding distinguishes joint commands and status, including channel zero',()=>{
  assert.deepEqual(source.filter(isRobotSource).map(c=>c.id), [1,3]);
  assert.equal(robotMatch('joints',source).id,1);
  assert.equal(robotChannels('jointplot',source)[0].id,1);
  assert.equal(robotChannels('jointplot',source).some(c=>c.id===2),false);
  assert.deepEqual(robotBindings({type:'jointplot',bindId:1},source),[1,0]);
  assert.deepEqual(robotBindings({type:'jointplot',bindId:1,settings:{commandChannel:-1}},source),[1]);
  assert.deepEqual(robotBindings({type:'joints',bindId:null,settings:{unbound:true}},source),[]);
  assert.equal(robotMatch('joints',[source[0]]),undefined);
  assert.equal(robotMatch('joints',[]),undefined);
});
test('dual tools retain their own commands and do not borrow the other side',()=>{
  assert.equal(robotCompanion('poseCommand',source,source[5]).id,6);
  assert.equal(robotCompanion('poseCommand',source,source[7]).id,4);
  assert.equal(robotCompanion('poseCommand',source.filter(c=>c.id!==6),source[5]),undefined);
});
test('navigation cost, plan and measured path remain distinct',()=>{
  const data=[ch(1,'/costmap','nav_msgs/OccupancyGrid'),ch(2,'/map','nav_msgs/OccupancyGrid'),
    ch(3,'/plan','nav_msgs/Path'),ch(4,'/path','nav_msgs/Path'),ch(5,'/odom','nav_msgs/Odometry')];
  assert.equal(robotMatch('navigation',data).id,2);
  assert.deepEqual(robotBindings({type:'navigation',bindId:2},data),[2,5,4,1,3]);
  assert.equal(robotMatch('path',[data[2]]),undefined);
});
