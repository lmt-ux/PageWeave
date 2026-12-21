import { bossJobs } from './plugins/bossJobs.js';
import { xhsComments } from './plugins/xhsComments.js';
import { apiStream } from './plugins/apiStream.js';
import { lists } from './plugins/lists.js';
import { comments } from './plugins/comments.js';

// Register packaged project modules here.
export const catalog = [xhsComments, apiStream, lists, comments, bossJobs];
