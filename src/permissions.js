// Roles, from least to most access. Each role can do everything the roles before it can.
const { get, all, getSettings } = require('./db');

const ROLES = ['contributor', 'section_editor', 'eic', 'admin'];
const ROLE_LABELS = { contributor: 'Contributor', section_editor: 'Section editor', eic: 'Editor-in-chief', admin: 'Admin' };
const rank = (role) => ROLES.indexOf(role);
const atLeast = (user, role) => !!user && rank(user.role) >= rank(role);

function userSectionIds(user) {
  if (!user) return [];
  if (user._sections) return user._sections;
  user._sections = all('SELECT section_id FROM user_sections WHERE user_id = ?', user.id).map((r) => r.section_id);
  return user._sections;
}

function isOwnStory(user, story) {
  if (!user || !story) return false;
  if (story.created_by === user.id) return true;
  if (user.person_id && get('SELECT 1 AS x FROM story_authors WHERE story_id = ? AND person_id = ?', story.id, user.person_id)) return true;
  return false;
}

// Editors with power over this story: section editors of its section, the EIC, and admins.
function editsSection(user, story) {
  if (atLeast(user, 'eic')) return true;
  if (user && user.role === 'section_editor') return story.section_id != null && userSectionIds(user).includes(story.section_id);
  return false;
}

function canViewStory(user, story) {
  return atLeast(user, 'section_editor') || isOwnStory(user, story);
}

function canEditStory(user, story) {
  if (editsSection(user, story)) return true;
  // Contributors (and editors outside their section) edit only their own unpublished drafts.
  return isOwnStory(user, story) && ['draft', 'changes'].includes(story.status);
}

// Publishing, scheduling, unpublishing and requesting changes.
function canPublish(user, story) {
  if (!user) return false;
  if (user.role === 'admin' && getSettings().admin_can_publish !== '1') return false;
  return editsSection(user, story);
}

function canDelete(user, story) {
  if (atLeast(user, 'admin')) return true;
  // Writers can throw away their own drafts that were never published.
  return isOwnStory(user, story) && !story.published_at && ['draft', 'changes'].includes(story.status);
}

module.exports = { ROLES, ROLE_LABELS, rank, atLeast, userSectionIds, isOwnStory, canViewStory, canEditStory, canPublish, canDelete };
