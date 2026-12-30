import { Router, type RequestHandler } from 'express';
import { isReservedUsername } from '../../utils/username.js';
import { getMe } from './users.service.js';

import { optionalAuth, requireAuth } from '../../middleware/auth.middleware.js';
import { validate } from '../../middleware/validate.middleware.js';
import { avatarUpload } from '../../middleware/avatar.middleware.js';
import { avatarRateLimiter } from '../../middleware/rateLimit.middleware.js';
import {
  blockUserHandler,
  changePasswordHandler,
  deleteMeHandler,
  followUserHandler,
  getByUsernameHandler,
  getFavoritesHandler,
  getMeHandler,
  getMyFollowingHandler,
  getReviewsHandler,
  listFollowersHandler,
  listFollowingHandler,
  listMyBlocksHandler,
  searchUsersHandler,
  unblockUserHandler,
  unfollowUserHandler,
  updateMeHandler,
  uploadMyAvatarHandler,
} from './users.controller.js';
import {
  changePasswordSchema,
  deleteMeSchema,
  favoritesQuerySchema,
  updateMeSchema,
  userReviewsQuerySchema,
  userSearchSchema,
} from './users.validator.js';

export const usersRouter = Router();

// Settings submits the username even when only other profile fields changed.
const omitUnchangedReservedName: RequestHandler = async (req, _res, next) => {
  try {
    if (req.auth && isReservedUsername(req.body?.username)) {
      const current = await getMe(req.auth.sub);
      if (current.username === req.body.username) delete req.body.username;
    }
    next();
  } catch (err) {
    next(err);
  }
};

// Kendi profil işlemleri (oturum gerektirir)
usersRouter.get('/me', requireAuth, getMeHandler);
usersRouter.get('/me/following', requireAuth, getMyFollowingHandler);
usersRouter.patch('/me', requireAuth, omitUnchangedReservedName, validate(updateMeSchema), updateMeHandler);
usersRouter.post('/me/password', requireAuth, validate(changePasswordSchema), changePasswordHandler);
usersRouter.post('/me/avatar', requireAuth, avatarRateLimiter, avatarUpload, uploadMyAvatarHandler);
usersRouter.get('/me/blocks', requireAuth, listMyBlocksHandler);
usersRouter.delete('/me', requireAuth, validate(deleteMeSchema), deleteMeHandler);

// Not: sabit yollar (/search) ve /:username/* alt rotaları /:username'den önce tanımlanmalı
usersRouter.get(
  '/search',
  (req, _res, next) => (req.query.q === undefined ? next('route') : next()),
  validate(userSearchSchema, 'query'),
  searchUsersHandler,
);
usersRouter.get(
  '/:username/favorites',
  validate(favoritesQuerySchema, 'query'),
  getFavoritesHandler,
);
usersRouter.get(
  '/:username/reviews',
  optionalAuth,
  validate(userReviewsQuerySchema, 'query'),
  getReviewsHandler,
);

// Takip et / takibi bırak
usersRouter.post('/:username/follow', requireAuth, followUserHandler);
usersRouter.delete('/:username/follow', requireAuth, unfollowUserHandler);

// Engelle / engeli kaldır
usersRouter.post('/:username/block', requireAuth, blockUserHandler);
usersRouter.delete('/:username/block', requireAuth, unblockUserHandler);

// Takipçi / takip edilen listeleri
usersRouter.get('/:username/followers', optionalAuth, listFollowersHandler);
usersRouter.get('/:username/following', optionalAuth, listFollowingHandler);

usersRouter.get('/:username', optionalAuth, getByUsernameHandler);
