import { ArchiveRepository } from '../repositories/archive.js';
import { CaptureService } from '../services/capture.js';
import { registerController } from '../controllers/browser.js';

const repository = new ArchiveRepository();
const service = new CaptureService(repository);
registerController(service);