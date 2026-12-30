import {lessons} from "../../../../docs-site/scripts/learn/lessons.mjs";
import {projectExercise} from "../../../../docs-site/scripts/learn/workshops.mjs";
export const exercise=(id,lang)=>projectExercise(id,["zh","en","de","fr","ja"].indexOf(lang),lessons);
