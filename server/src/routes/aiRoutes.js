import { Router } from 'express';
import { chat, streamChat } from '../controllers/aiController.js';

const router = Router();

router.post('/chat', chat);
router.post('/chat/stream', streamChat);

export default router;
