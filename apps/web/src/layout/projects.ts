export const projects = {
  parking: { icon:"video", title:"tpl.parking.name", summary:"start.parking", group:"vehicle", alias:"camera parking surround" },
  perception: { icon:"cube", title:"tpl.perception.name", summary:"start.perception", group:"vehicle", alias:"lidar 3d detection" },
  gps: { icon:"map", title:"start.gpsTitle", summary:"start.gps", group:"vehicle", alias:"gnss gps rtk map" },
  ros: { icon:"frames", title:"start.rosTitle", summary:"start.ros", group:"robot", alias:"ros1 ros2 laser tf" },
  amr: { icon:"map", title:"start.amrTitle", summary:"start.amr", group:"robot", alias:"amr agv slam navigation" },
  arm: { icon:"frames", title:"start.armTitle", summary:"start.arm", group:"robot", alias:"manipulator urdf robot arm joints" },
  grasp: { icon:"video", title:"start.graspTitle", summary:"start.grasp", group:"robot", alias:"gripper grasp imitation learning episode" },
  humanoid: { icon:"activity", title:"start.humanoidTitle", summary:"start.humanoid", group:"robot", alias:"bimanual humanoid balance" },
  px4: { icon:"compass", title:"start.px4Title", summary:"start.px4", group:"air", alias:"uav px4 fmu" },
  remote: { icon:"activity", title:"tpl.remote.name", summary:"start.remote", group:"general", alias:"logs diagnostics" },
} as const;
